import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { RevenueCatOptions } from 'src/customer-billing/revenuecat.types';
import { pointLedgerKeyFilter } from 'src/point/point-ledger-idempotency';
import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import {
  contributionFromConversion,
  contributionSnapshotForNonConversionEvent,
  conversionTransitionPolicy,
  customerOffer,
  deltaForNonConversionEvent,
  matchesBrandPurchaseTask,
  membershipQualifiesAt,
  prefetchQuestFxQuotesForEvent,
  questEventSelectionDate,
  QuestEventFxQuotes,
  questFxQuoteNeededForEvent,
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
import { MongoQuestTaskAwardsAdapter } from './quest-task-awards.mongo.adapter';
import {
  buildReferralAttributionRepairedOutboxDoc,
  buildReferralPhoneVerifiedOutboxDoc,
} from './referral-phone-verified-recovery';

/** The spec still lists models in the old constructor order. */
function progressServiceFromModels(
  quest: unknown,
  user: unknown,
  membership: unknown,
  point: unknown,
  ingestion: unknown,
  progress: unknown,
  contribution: unknown,
  conversion: unknown,
  fx: unknown,
  hook: unknown,
  revenueCat: unknown,
  claims?: unknown,
  v2StartLine?: unknown,
  brand?: unknown,
) {
  return new QuestTaskProgressService(
    new MongoQuestTaskAwardsAdapter(
      quest as never,
      user as never,
      membership as never,
      point as never,
      ingestion as never,
      progress as never,
      contribution as never,
      conversion as never,
      claims as never,
      brand as never,
    ),
    fx as never,
    hook as never,
    revenueCat as never,
    v2StartLine as never,
  );
}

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

  it('goal progress counts an order to the nearest satang, the written exception to cut-never-round (#3106 owner call 2)', async () => {
    const quoteToThb = jest.fn().mockResolvedValue({
      rate: 33.35,
      as_of: new Date('2026-07-17T00:00:00.000Z'),
      source: 'test-fx',
    });
    await expect(
      contributionFromConversion(
        {
          event_type: 'approved',
          occurred_at: new Date('2026-07-16T23:59:00.000Z'),
          current: {
            conversion_status: 'approved',
            sale_amount: 29.99,
            payout: 1,
            currency: 'USD',
          },
        },
        { quoteToThb },
        0,
      ),
    ).resolves.toMatchObject({
      delta_thb_minor: 100_017,
      active_thb_minor: 100_017,
    });
  });

  it('a 30 USD order at 33.3333 counts 1,000.00 THB toward the goal (#3106 owner call 2)', async () => {
    const quoteToThb = jest.fn().mockResolvedValue({
      rate: 33.3333,
      as_of: new Date('2026-07-17T00:00:00.000Z'),
      source: 'test-fx',
    });
    await expect(
      contributionFromConversion(
        {
          event_type: 'approved',
          occurred_at: new Date('2026-07-16T23:59:00.000Z'),
          current: {
            conversion_status: 'approved',
            sale_amount: 30,
            payout: 1,
            currency: 'USD',
          },
        },
        { quoteToThb },
        0,
      ),
    ).resolves.toMatchObject({ active_thb_minor: 100_000 });
  });

  describe('#6458 Part 2: quotes fetched before the outbox transaction', () => {
    const at = new Date('2026-07-17T06:00:00.000Z');
    const earning = {
      conversion_status: 'approved',
      sale_amount: 4,
      payout: 1,
    };
    const usdEvent = {
      event_type: 'approved',
      occurred_at: at,
      current: { ...earning, currency: 'USD' },
    };
    const quote = {
      rate: 35,
      as_of: new Date('2026-07-16T00:00:00.000Z'),
      source: 'test-fx',
    };

    it('asks for a quote in exactly the cases contributionFromConversion asks for one', async () => {
      const events: Array<Record<string, unknown>> = [
        usdEvent,
        {
          event_type: 'correction',
          occurred_at: at,
          current: { ...earning, currency: 'usd' },
        },
        {
          event_type: 'requalified',
          occurred_at: at,
          current: { ...earning, currency: ' jpy ' },
        },
        {
          event_type: 'approved',
          occurred_at: at,
          current: { ...earning, currency: ' thb ' },
        },
        {
          event_type: 'approved',
          occurred_at: at,
          current: { ...earning, currency: 'thb' },
        },
        { event_type: 'approved', occurred_at: at, current: { ...earning } },
        {
          event_type: 'reversed',
          occurred_at: at,
          current: { ...earning, currency: 'USD' },
        },
        {
          event_type: 'pending',
          occurred_at: at,
          current: {
            ...earning,
            conversion_status: 'pending',
            currency: 'USD',
          },
        },
        {
          event_type: 'correction',
          occurred_at: at,
          current: { ...earning, payout: 0, currency: 'USD' },
        },
        {
          event_type: 'correction',
          occurred_at: at,
          current: { ...earning, sale_amount: 0, currency: 'USD' },
        },
        {
          event_type: 'approved',
          occurred_at: 'not a date',
          current: { ...earning, currency: 'USD' },
        },
        { event_type: 'approved', current: { ...earning, currency: 'USD' } },
      ];
      const asked: Array<unknown> = [];
      for (const event of events) {
        const quoteToThb = jest.fn().mockResolvedValue(quote);
        await contributionFromConversion(
          event as never,
          { quoteToThb },
          0,
        ).catch(() => undefined);
        expect(quoteToThb.mock.calls.length).toBeLessThanOrEqual(1);
        const [call] = quoteToThb.mock.calls;
        expect(
          questFxQuoteNeededForEvent('affiliate_conversion', event),
        ).toEqual(call ? { currency: call[0], at: call[1] } : null);
        asked.push(call?.[0] ?? null);
      }
      // The matrix covers both answers.
      expect(asked).toEqual([
        'USD',
        'USD',
        ' JPY ',
        ' THB ',
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ]);
      // Only an affiliate conversion carries a conversion to quote.
      expect(
        questFxQuoteNeededForEvent('account_registration', usdEvent),
      ).toBeNull();
      expect(questFxQuoteNeededForEvent('partner_action', usdEvent)).toBeNull();
    });

    it('fetches one immutable snapshot per event, and every read of the same currency and reference date shares it', async () => {
      const provider = { quoteToThb: jest.fn().mockResolvedValue(quote) };
      const eventFx = await prefetchQuestFxQuotesForEvent(
        provider,
        'affiliate_conversion',
        { ...usdEvent, current: { ...earning, currency: 'usd' } },
      );
      expect(provider.quoteToThb).toHaveBeenCalledTimes(1);
      expect(provider.quoteToThb).toHaveBeenCalledWith('USD', at);

      const [first, second, laterSameDay] = await Promise.all([
        eventFx.quoteToThb('usd', at),
        eventFx.quoteToThb('USD', at),
        eventFx.quoteToThb('USD', new Date('2026-07-17T23:00:00.000Z')),
      ]);
      expect(first).toBe(quote);
      expect(second).toBe(quote);
      expect(laterSameDay).toBe(quote);
      expect(provider.quoteToThb).toHaveBeenCalledTimes(1);
    });

    it('answers "no quote" for a pair it was not seeded with, and never calls a provider', async () => {
      const provider = { quoteToThb: jest.fn().mockResolvedValue(quote) };
      const thbFx = await prefetchQuestFxQuotesForEvent(
        provider,
        'affiliate_conversion',
        { ...usdEvent, current: { ...earning, currency: 'THB' } },
      );
      expect(provider.quoteToThb).not.toHaveBeenCalled();
      await expect(thbFx.quoteToThb('USD', at)).resolves.toBeNull();

      const usdFx = await prefetchQuestFxQuotesForEvent(
        provider,
        'affiliate_conversion',
        usdEvent,
      );
      // Another currency, or another reference date, was not seeded.
      await expect(usdFx.quoteToThb('JPY', at)).resolves.toBeNull();
      await expect(
        usdFx.quoteToThb('USD', new Date('2026-07-19T06:00:00.000Z')),
      ).resolves.toBeNull();
      expect(provider.quoteToThb).toHaveBeenCalledTimes(1);

      // Unseeded, a spend contribution fails as a missing quote always has.
      await expect(
        contributionFromConversion(usdEvent, new QuestEventFxQuotes(), 0),
      ).rejects.toBeInstanceOf(QuestFxUnavailableError);
    });

    it('seeds a failed fetch instead of throwing, and every read answers it the same way', async () => {
      const outage = new Error('rate source down');
      const throwing = { quoteToThb: jest.fn().mockRejectedValue(outage) };
      const failedFx = await prefetchQuestFxQuotesForEvent(
        throwing,
        'affiliate_conversion',
        usdEvent,
      );
      await expect(failedFx.quoteToThb('USD', at)).rejects.toBe(outage);
      await expect(failedFx.quoteToThb('USD', at)).rejects.toBe(outage);
      expect(throwing.quoteToThb).toHaveBeenCalledTimes(1);

      const unavailable = { quoteToThb: jest.fn().mockResolvedValue(null) };
      const noQuote = await prefetchQuestFxQuotesForEvent(
        unavailable,
        'affiliate_conversion',
        usdEvent,
      );
      await expect(
        contributionFromConversion(usdEvent, noQuote, 0),
      ).rejects.toBeInstanceOf(QuestFxUnavailableError);
      await expect(
        contributionFromConversion(usdEvent, noQuote, 0),
      ).rejects.toBeInstanceOf(QuestFxUnavailableError);
      expect(unavailable.quoteToThb).toHaveBeenCalledTimes(1);
    });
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

  it('names the task shop like the shop page: linked Brand, else no programme text (#2839)', () => {
    const task = (offer: Record<string, unknown>) =>
      ({ task_type: 'brand_purchase', offer }) as never;
    expect(
      customerOffer(
        task({ _id: 'offer-1', offer_name_display: 'Adidas MY - CPS' }),
      )?.name,
    ).toBe('Adidas');
    const brandId = new Types.ObjectId();
    const shopee = task({
      _id: 'offer-2',
      offer_name: 'Shopee TH (KOL) - CPS',
      brand_id: brandId,
    });
    expect(
      customerOffer(
        shopee,
        new Map([[brandId.toHexString(), 'Shopee Official']]),
      )?.name,
    ).toBe('Shopee Official');
    expect(customerOffer(shopee)?.name).toBe('Shopee');
  });

  it('getCustomerProgress > reads each task shop Brand once and names the shop after it (#2839)', async () => {
    const brandId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const quest = {
      _id: new Types.ObjectId(),
      reward_model: 'task_v2',
      config_revision: 1,
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T16:59:59.999Z'),
      reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
      audience: { kind: 'all', tier_ids: [] },
      tasks: [
        {
          task_key: 'task_brand_purchase_001',
          task_type: 'brand_purchase',
          offer: {
            _id: offerId,
            offer_id: 10,
            merchant_id: 20,
            offer_name: 'Shopee TH (KOL) - CPS',
            brand_id: brandId,
          },
          offer_id: 10,
          merchant_id: 20,
          points: 10,
          sort_order: 0,
          enabled: true,
          wording_en: 'Shop',
          wording_th: 'ช้อป',
          notes: '',
        },
      ],
    };
    const populate = jest.fn().mockResolvedValue([quest]);
    const chain = { sort: () => chain, populate };
    const brandLean = jest
      .fn()
      .mockResolvedValue([{ _id: brandId, brand_name: 'Shopee Official' }]);
    const brandModel = {
      find: jest.fn(() => ({ select: () => ({ lean: brandLean }) })),
    };
    const service = progressServiceFromModels(
      { find: jest.fn().mockReturnValue(chain) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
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
      undefined,
      undefined,
      brandModel as never,
    );

    const [progress] = await service.getCustomerProgress(
      new Types.ObjectId().toHexString(),
      new Date('2026-07-17T00:00:00.000Z'),
    );

    expect(populate).toHaveBeenCalledWith({
      path: 'tasks.offer',
      select: expect.stringMatching(/\bbrand_id$/),
    });
    expect(brandModel.find).toHaveBeenCalledTimes(1);
    expect(progress.tasks[0].offer).toMatchObject({
      id: offerId.toHexString(),
      name: 'Shopee Official',
    });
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

  it('#3118 item 6: an order held for review is not earning, so it moves no quest task until it is released', () => {
    const questEnd = new Date('2026-07-31T16:59:59.999Z');
    const held = {
      event_type: 'pending',
      occurred_at: new Date('2026-07-18T00:00:00.000Z'),
      current: {
        conversion_status: 'quarantined',
        sale_amount: 150,
        payout: 5,
      },
    };
    expect(
      conversionTransitionPolicy(held, questEnd, true, 0, true),
    ).toMatchObject({ currentlyEarning: false });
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
    const service = progressServiceFromModels(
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

  // A referral quest must declare a per-inviter cap (#2819); these cases are
  // about the split, so the cap is set well out of reach.
  const referralQuest = (
    questId: Types.ObjectId,
    completionRule: 'account_created' | 'first_earning_conversion',
    points = 100,
    rewardCaps: Record<string, number | null> = {
      max_awards_per_user: null,
      max_referrals_per_user: 20,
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
      max_referrals_per_user: 20,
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
      // The read after a lock that matched nothing (`refuseIfMerged`).
      findOne: jest.fn().mockResolvedValue(null),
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
      distinct: jest.fn().mockResolvedValue([]),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const contributionModel = {
      findOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue([{}]),
    };
    const failureHook = { afterStage: jest.fn().mockResolvedValue(undefined) };
    const service = progressServiceFromModels(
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

  // #4336 (#5199 review M2): the award lock matches only a beneficiary with
  // no merge pointer, so an award for a merged (closed) inviter is refused
  // and nothing is written to it. A malformed pointer is refused too.
  it.each([
    ['an id', () => new Types.ObjectId()],
    ['a malformed value', () => 'not-an-id'],
  ])(
    'given an inviter merged into another account (pointer: %s) > the award is refused, no points written',
    async (_label, pointer) => {
      const referrerId = new Types.ObjectId();
      const refereeId = new Types.ObjectId();
      const { service, pointModel, userModel } = harness('account_created', {
        _id: refereeId,
        verified_phone_e164: '+66812345678',
        createdAt: occurredAt,
      });
      userModel.updateOne.mockImplementation(
        async (filter: Record<string, unknown>) => ({
          matchedCount: filter.merged_into_user_id === null ? 0 : 1,
        }),
      );
      userModel.findOne.mockResolvedValue({
        _id: referrerId,
        merged_into_user_id: pointer(),
      });

      await expect(
        service.applyOutboxInSession(
          outboxFor(referrerId, refereeId),
          undefined as never,
        ),
      ).rejects.toEqual(new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE));

      expect(userModel.updateOne).toHaveBeenCalledWith(
        { _id: referrerId, merged_into_user_id: null },
        { $inc: { quest_task_award_lock_seq: 1 } },
        { session: undefined },
      );
      expect(awardedPoints(pointModel)).toEqual([]);
    },
  );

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

/*
 * The engine's collections, held in memory, so a sequence of outbox rows can
 * run through the real service one after another and each event sees what the
 * earlier ones left behind. The per-inviter cap, the two referral halves and
 * the recovery gate are all questions about earlier events, which per-call
 * mocks cannot answer.
 *
 * The filter matcher covers only the shapes the service sends (equality,
 * `$exists`, `$gt`, `$or`) and throws on anything else, so a new query shape
 * fails loudly here instead of silently matching.
 */
type MemoryRow = Record<string, unknown>;

function memoryMatches(row: MemoryRow, filter: MemoryRow): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') {
      return (expected as MemoryRow[]).some((clause) =>
        memoryMatches(row, clause),
      );
    }
    const actual = row[key];
    if (
      expected !== null &&
      typeof expected === 'object' &&
      !(expected instanceof Types.ObjectId) &&
      !(expected instanceof Date)
    ) {
      const operators = expected as Record<string, unknown>;
      if ('$exists' in operators) {
        return (
          (actual !== undefined && actual !== null) ===
          Boolean(operators.$exists)
        );
      }
      if ('$gt' in operators) return Number(actual) > Number(operators.$gt);
      if ('$gte' in operators) {
        return Number(actual) >= Number(operators.$gte);
      }
      if ('$ne' in operators) return String(actual) !== String(operators.$ne);
      if ('$in' in operators) {
        return (operators.$in as unknown[]).some(
          (value) => String(value) === String(actual),
        );
      }
      throw new Error(`memory model: unsupported filter on ${key}`);
    }
    return String(actual) === String(expected);
  });
}

/**
 * A pointLedgerKeyFilter key (`{ $eq, $type: 'string' }`) matches by its `$eq`,
 * the value the index it names holds. A plain key and every other filter pass
 * through unchanged.
 */
function plainFilter(filter: MemoryRow): MemoryRow {
  const key = filter.idempotency_key;
  if (key === null || typeof key !== 'object' || !('$eq' in key)) return filter;
  return { ...filter, idempotency_key: (key as { $eq: unknown }).$eq };
}

function memoryCollection() {
  const rows: MemoryRow[] = [];
  const equalityFields = (filter: MemoryRow) =>
    Object.fromEntries(
      Object.entries(filter).filter(
        ([key, value]) =>
          !key.startsWith('$') &&
          (value === null ||
            typeof value !== 'object' ||
            value instanceof Types.ObjectId ||
            value instanceof Date),
      ),
    );
  return {
    rows,
    find: jest.fn((filter: MemoryRow) => ({
      lean: async () => rows.filter((row) => memoryMatches(row, filter)),
    })),
    findOne: jest.fn(
      async (filter: MemoryRow) =>
        rows.find((row) => memoryMatches(row, plainFilter(filter))) ?? null,
    ),
    countDocuments: jest.fn(
      async (filter: MemoryRow) =>
        rows.filter((row) => memoryMatches(row, filter)).length,
    ),
    distinct: jest.fn(async (field: string, filter: MemoryRow) => [
      ...new Map(
        rows
          .filter((row) => memoryMatches(row, filter))
          .map((row) => [String(row[field]), row[field]]),
      ).values(),
    ]),
    create: jest.fn(async (docs: MemoryRow[]) => {
      rows.push(...docs.map((doc) => ({ _id: new Types.ObjectId(), ...doc })));
      return docs;
    }),
    updateOne: jest.fn(
      async (
        filter: MemoryRow,
        update: { $set?: MemoryRow; $setOnInsert?: MemoryRow },
        options: { upsert?: boolean } = {},
      ) => {
        const plain = plainFilter(filter);
        const found = rows.find((row) => memoryMatches(row, plain));
        if (found) {
          Object.assign(found, update.$set ?? {});
          return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
        }
        if (!options.upsert) {
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        }
        rows.push({
          _id: new Types.ObjectId(),
          ...equalityFields(plain),
          ...(update.$setOnInsert ?? {}),
          ...(update.$set ?? {}),
        });
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      },
    ),
  };
}

const QUEST_START_2819 = new Date('2026-07-01T00:00:00.000Z');
const QUEST_END_2819 = new Date('2026-07-31T16:59:59.999Z');
const IN_WINDOW_2819 = new Date('2026-07-10T00:00:00.000Z');

function referralQuest2819(
  overrides: {
    completionRule?: 'account_created' | 'first_earning_conversion';
    points?: number;
    maxReferrals?: number | null;
  } = {},
) {
  return {
    _id: new Types.ObjectId(),
    reward_model: 'task_v2',
    publication_status: 'published',
    config_revision: 1,
    start_date: QUEST_START_2819,
    end_date: QUEST_END_2819,
    reward_caps: {
      max_awards_per_user: null,
      max_referrals_per_user:
        overrides.maxReferrals === undefined ? 20 : overrides.maxReferrals,
    },
    audience: { kind: 'all', tier_ids: [] },
    tasks: [
      {
        task_key: 'task_friend_referral_2819',
        task_type: 'friend_referral',
        completion_rule: overrides.completionRule ?? 'account_created',
        points: overrides.points ?? 100,
        sort_order: 0,
        enabled: true,
        wording: 'Refer a friend',
        wording_en: 'Refer a friend',
        wording_th: 'ชวนเพื่อน',
        notes: '',
      },
    ],
  };
}

function memoryEngine(
  quest:
    | ReturnType<typeof referralQuest2819>
    | Array<ReturnType<typeof referralQuest2819>>,
  users: Array<Record<string, unknown>>,
  options: {
    /** ReferralClaim rows; omitted, the engine runs without the claim model. */
    claims?: MemoryRow[];
    /**
     * #2586 — the REFERRAL_V2_ENABLED start line. Omitted, the engine runs
     * without the provider, exactly as every module did before it existed.
     */
    v2StartLine?: () => Promise<Date | null>;
    /**
     * #2867 F1: `memberships` rows and the RevenueCat options the GoGoPass
     * Quest bonus reads. Omitted, no membership is found and no GoGoPass
     * tier is configured, exactly as before.
     */
    memberships?: MemoryRow[];
    revenueCatOptions?: RevenueCatOptions;
  } = {},
) {
  const usersById = new Map(users.map((user) => [String(user._id), user]));
  const progress = memoryCollection();
  const points = memoryCollection();
  const ingestions = memoryCollection();
  const contributions = memoryCollection();
  const conversionStates = memoryCollection();
  const claims = options.claims ? memoryCollection() : undefined;
  claims?.rows.push(...(options.claims ?? []));
  const memberships = options.memberships ? memoryCollection() : undefined;
  memberships?.rows.push(...(options.memberships ?? []));
  const userModel = {
    findById: jest.fn(async (id: unknown) => usersById.get(String(id)) ?? null),
    // The merge-family walk (#4336 slice B2 review M2): rows by `_id`.
    find: jest.fn((filter: MemoryRow) => ({
      lean: async () => users.filter((user) => memoryMatches(user, filter)),
    })),
    // The per-inviter lock (acquireAwardCapacity).
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
  };
  const service = progressServiceFromModels(
    {
      find: jest.fn().mockResolvedValue(Array.isArray(quest) ? quest : [quest]),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    } as never,
    userModel as never,
    (memberships ?? { findOne: jest.fn().mockResolvedValue(null) }) as never,
    points as never,
    ingestions as never,
    progress as never,
    contributions as never,
    conversionStates as never,
    {} as never,
    { afterStage: jest.fn().mockResolvedValue(undefined) } as never,
    (options.revenueCatOptions ?? {}) as never,
    claims as never,
    options.v2StartLine as never,
  );
  return {
    service,
    userModel,
    progress,
    points,
    claims,
    apply: (outbox: Record<string, unknown>) =>
      service.applyOutboxInSession(outbox, undefined as never),
    bonusLedger: () =>
      points.rows.filter(
        (row) => row.action === 'quest_task_v2_gogopass_bonus',
      ),
    ledger: () =>
      points.rows.filter((row) => row.action === 'quest_task_v2') as Array<{
        idempotency_key: string;
        point: number;
        type: string;
        user_id: unknown;
        referral_id: unknown;
      }>,
    ingestionStatus: (sourceEventId: string) =>
      ingestions.rows.find((row) => row.source_event_id === sourceEventId)
        ?.status,
  };
}

function signUpOutbox(
  friend: Types.ObjectId,
  inviter: Types.ObjectId,
  occurredAt = IN_WINDOW_2819,
) {
  return {
    source_type: 'account_registration',
    source_event_id: `account:${friend.toHexString()}:created:v1`,
    aggregate_id: friend.toHexString(),
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: occurredAt,
    payload: {
      user_id: friend.toHexString(),
      registration_source: 'line',
      referrer_id: inviter.toHexString(),
    },
  };
}

function purchaseOutbox(
  friend: Types.ObjectId,
  conversionId: string,
  transition: { eventType: 'approved' | 'reversed'; version: number } = {
    eventType: 'approved',
    version: 1,
  },
  purchasedAt = new Date('2026-07-12T00:00:00.000Z'),
) {
  const current = {
    user_id: friend.toHexString(),
    datetime_conversion: purchasedAt,
    conversion_status:
      transition.eventType === 'reversed' ? 'rejected' : 'approved',
    sale_amount: 500,
    payout: 25,
    currency: 'THB',
    offer_id: 10,
    merchant_id: 20,
  };
  return {
    source_type: 'affiliate_conversion',
    source_event_id: `conversion:involve:default:${conversionId}:transition:v${transition.version}`,
    aggregate_id: `involve:default:${conversionId}`,
    event_type: transition.eventType,
    transition_version: transition.version,
    occurred_at: purchasedAt,
    payload: {
      event_type: transition.eventType,
      occurred_at: purchasedAt,
      transition_version: transition.version,
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: conversionId,
      current,
    },
  };
}

describe('referral points are capped per inviter per quest (#2819)', () => {
  /*
   * Owner decision D1 reverses #2538's "no ceiling" for referral points: a
   * quest's board pays THB prizes, and without a ceiling cheap sign-ups farm
   * rank. `reward_caps.max_referrals_per_user` is the number of distinct
   * friends one inviter can score in one quest.
   */
  const friend = (inviter: Types.ObjectId, createdAt = IN_WINDOW_2819) => ({
    _id: new Types.ObjectId(),
    referred_by: inviter.toHexString(),
    createdAt,
  });

  it('given a cap of 2 > when a third friend joins > pays only the first two', async () => {
    const inviter = new Types.ObjectId();
    const friends = [friend(inviter), friend(inviter), friend(inviter)];
    const engine = memoryEngine(referralQuest2819({ maxReferrals: 2 }), [
      ...friends,
    ]);

    for (const each of friends) {
      await engine.apply(signUpOutbox(each._id, inviter));
    }

    expect(engine.ledger().map((row) => String(row.referral_id))).toEqual([
      String(friends[0]._id),
      String(friends[1]._id),
    ]);
  });

  it('given the cap is reached > records why the next friend was skipped', async () => {
    const inviter = new Types.ObjectId();
    const friends = [friend(inviter), friend(inviter)];
    const engine = memoryEngine(
      referralQuest2819({ maxReferrals: 1 }),
      friends,
    );

    await engine.apply(signUpOutbox(friends[0]._id, inviter));
    const outcome = await engine.apply(signUpOutbox(friends[1]._id, inviter));

    expect(outcome.effects).toEqual([
      expect.objectContaining({ cap_reached: 'max_referrals_per_user' }),
    ]);
    const skipped = engine.progress.rows.find(
      (row) => String(row.referee_user_id) === String(friends[1]._id),
    );
    expect(skipped).toMatchObject({
      cap_reached: true,
      cap_reason: 'max_referrals_per_user',
      active_award: false,
      completed: false,
      current_value: 0,
    });
  });

  it('given a skipped friend > when they arrive again through a recovery row > they are still skipped', async () => {
    // Deterministic: the same over-cap friend is refused however many rows
    // name them, because the slot count only ever moves on an award.
    const inviter = new Types.ObjectId();
    const friends = [friend(inviter), friend(inviter)];
    const engine = memoryEngine(
      referralQuest2819({ maxReferrals: 1 }),
      friends,
    );

    await engine.apply(signUpOutbox(friends[0]._id, inviter));
    await engine.apply(signUpOutbox(friends[1]._id, inviter));
    await engine.apply(
      buildReferralPhoneVerifiedOutboxDoc({
        userId: friends[1]._id,
        referrerId: inviter,
        occurredAt: new Date('2026-07-20T00:00:00.000Z'),
      }) as unknown as Record<string, unknown>,
    );

    expect(engine.ledger()).toHaveLength(1);
  });

  it('given the cap is per inviter > another inviter keeps their own slots', async () => {
    const first = new Types.ObjectId();
    const second = new Types.ObjectId();
    const friends = [friend(first), friend(second)];
    const engine = memoryEngine(
      referralQuest2819({ maxReferrals: 1 }),
      friends,
    );

    await engine.apply(signUpOutbox(friends[0]._id, first));
    await engine.apply(signUpOutbox(friends[1]._id, second));

    expect(engine.ledger()).toHaveLength(2);
  });

  it('given account+purchase > the second half of a counted friend does not take a second slot', async () => {
    // The cap counts PEOPLE. A friend who joined and then bought owns two
    // progress rows; counting rows would spend two slots on one friend.
    const inviter = new Types.ObjectId();
    const counted = friend(inviter);
    const engine = memoryEngine(
      referralQuest2819({
        completionRule: 'first_earning_conversion',
        maxReferrals: 1,
      }),
      [counted],
    );

    await engine.apply(signUpOutbox(counted._id, inviter));
    await engine.apply(purchaseOutbox(counted._id, 'C-counted'));

    expect(engine.ledger().map((row) => row.point)).toEqual([50, 50]);
  });

  // #4336 review round 1 money L3: the purchased half follows the inviter's
  // merge pointer before the self check.
  it('given account+purchase > control: a friend whose inviter was never merged > the purchased half pays the inviter', async () => {
    const inviter = new Types.ObjectId();
    const buyer = friend(inviter);
    const engine = memoryEngine(
      referralQuest2819({ completionRule: 'first_earning_conversion' }),
      [buyer, { _id: inviter }],
    );

    await engine.apply(purchaseOutbox(buyer._id, 'C-control-4336'));

    expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
      inviter.toHexString(),
    ]);
  });

  it('given account+purchase > a kept account invited by its own closed account > its own purchase pays no half (self-referral across the merge)', async () => {
    const closedId = new Types.ObjectId();
    const kept = friend(closedId);
    const closed = { _id: closedId, merged_into_user_id: kept._id };
    const engine = memoryEngine(
      referralQuest2819({ completionRule: 'first_earning_conversion' }),
      [kept, closed],
    );

    await engine.apply(purchaseOutbox(kept._id, 'C-self-4336'));

    expect(engine.ledger()).toEqual([]);
  });

  /**
   * #4336 slice B2 review M2: C earned the purchased half for F, then C was
   * merged into K and F's `referred_by` moved to K. A later purchase must not
   * pay K the same half: the "once per friend" fences ask K and every
   * account merged into it.
   */
  it('given account+purchase > the closed account was paid the purchased half, then merged > a later purchase pays the kept account nothing', async () => {
    const closedId = new Types.ObjectId();
    const keptId = new Types.ObjectId();
    const buyer = friend(closedId);
    const closedRow: MemoryRow = { _id: closedId };
    const keptRow: MemoryRow = { _id: keptId };
    const engine = memoryEngine(
      referralQuest2819({ completionRule: 'first_earning_conversion' }),
      [buyer, closedRow, keptRow],
    );
    await engine.apply(purchaseOutbox(buyer._id, 'C-paid-before-merge'));
    expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
      closedId.toHexString(),
    ]);

    closedRow.merged_into_user_id = keptId;
    keptRow.merged_account_ids = [closedId];
    buyer.referred_by = keptId.toHexString();
    await engine.apply(purchaseOutbox(buyer._id, 'C-after-merge'));

    expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
      closedId.toHexString(),
    ]);
  });

  it('given account+purchase > control: a kept account whose merged account never paid this friend > the half pays the kept account', async () => {
    const closedId = new Types.ObjectId();
    const keptId = new Types.ObjectId();
    const buyer = friend(keptId);
    const engine = memoryEngine(
      referralQuest2819({ completionRule: 'first_earning_conversion' }),
      [
        buyer,
        { _id: closedId, merged_into_user_id: keptId },
        { _id: keptId, merged_account_ids: [closedId] },
      ],
    );

    await engine.apply(purchaseOutbox(buyer._id, 'C-kept-own-friend'));

    expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
      keptId.toHexString(),
    ]);
  });

  it('given account+purchase > a friend whose inviter was merged into another account > the purchased half pays the kept account, never the closed one', async () => {
    const keptInviter = new Types.ObjectId();
    const closedInviter = {
      _id: new Types.ObjectId(),
      merged_into_user_id: keptInviter.toHexString(),
    };
    const buyer = friend(closedInviter._id);
    const engine = memoryEngine(
      referralQuest2819({ completionRule: 'first_earning_conversion' }),
      [buyer, closedInviter, { _id: keptInviter }],
    );

    await engine.apply(purchaseOutbox(buyer._id, 'C-forward-4336'));

    expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
      keptInviter.toHexString(),
    ]);
  });

  /**
   * #4336 review round 2 (MR2-2), probe Q1: C was invited by X, K by Y, and
   * C was merged into K. A purchase made on C (its click) is stored on K,
   * pinned to C (`merged_from_user_id`). The purchased half must pay X, as
   * with no merge, and never Y.
   */
  describe('a purchase a merge moved to the kept account (review round 2 MR2-2)', () => {
    /** The purchase as the lifecycle snapshots it: owner K, pinned to C. */
    function movedPurchase(
      owner: Types.ObjectId,
      pinned: Types.ObjectId,
      conversionId: string,
    ) {
      const outbox = purchaseOutbox(owner, conversionId);
      (outbox.payload.current as Record<string, unknown>).merged_from_user_id =
        pinned.toHexString();
      return outbox;
    }

    it('control, no merge: the purchase on C pays X', async () => {
      const x = new Types.ObjectId();
      const c = friend(x);
      const engine = memoryEngine(
        referralQuest2819({ completionRule: 'first_earning_conversion' }),
        [c, { _id: x }],
      );

      await engine.apply(purchaseOutbox(c._id, 'C-q1-control'));

      expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
        x.toHexString(),
      ]);
    });

    it('merged: the moved purchase pays X, the closed account inviter, and Y gets nothing', async () => {
      const x = new Types.ObjectId();
      const y = new Types.ObjectId();
      const k = friend(y);
      const c = { ...friend(x), merged_into_user_id: k._id };
      const engine = memoryEngine(
        referralQuest2819({ completionRule: 'first_earning_conversion' }),
        [c, k, { _id: x }, { _id: y }],
      );

      await engine.apply(movedPurchase(k._id, c._id, 'C-q1-merged'));

      expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
        x.toHexString(),
      ]);
      expect(String(engine.ledger()[0].referral_id)).toBe(c._id.toHexString());
    });

    it('merged: C was invited by K (the member own account) > no half (self-referral across the merge)', async () => {
      const y = new Types.ObjectId();
      const k = friend(y);
      const c = { ...friend(k._id), merged_into_user_id: k._id };
      const engine = memoryEngine(
        referralQuest2819({ completionRule: 'first_earning_conversion' }),
        [c, k, { _id: y }],
      );

      await engine.apply(movedPurchase(k._id, c._id, 'C-q1-self'));

      expect(engine.ledger()).toEqual([]);
    });

    it('merged: a pin that is not an account id > no half (fail closed)', async () => {
      const y = new Types.ObjectId();
      const k = friend(y);
      const engine = memoryEngine(
        referralQuest2819({ completionRule: 'first_earning_conversion' }),
        [k, { _id: y }],
      );
      const outbox = purchaseOutbox(k._id, 'C-q1-bad-pin');
      (outbox.payload.current as Record<string, unknown>).merged_from_user_id =
        'Somchai';

      await engine.apply(outbox);

      expect(engine.ledger()).toEqual([]);
    });
  });

  it('given account+purchase > the inviter merge link is broken > no half is paid (fail closed)', async () => {
    const closedInviter = {
      _id: new Types.ObjectId(),
      merged_into_user_id: 'Somchai',
    };
    const buyer = friend(closedInviter._id);
    const engine = memoryEngine(
      referralQuest2819({ completionRule: 'first_earning_conversion' }),
      [buyer, closedInviter],
    );

    await engine.apply(purchaseOutbox(buyer._id, 'C-broken-4336'));

    expect(engine.ledger()).toEqual([]);
  });

  it('given account+purchase > a friend skipped at sign-up earns no purchased half either', async () => {
    const inviter = new Types.ObjectId();
    const counted = friend(inviter);
    const overCap = friend(inviter);
    const engine = memoryEngine(
      referralQuest2819({
        completionRule: 'first_earning_conversion',
        maxReferrals: 1,
      }),
      [counted, overCap],
    );

    await engine.apply(signUpOutbox(counted._id, inviter));
    await engine.apply(signUpOutbox(overCap._id, inviter));
    await engine.apply(purchaseOutbox(overCap._id, 'C-over-cap'));

    expect(engine.ledger().map((row) => String(row.referral_id))).toEqual([
      String(counted._id),
    ]);
  });

  it('given a counted friend whose purchase was reversed > their slot is not freed', async () => {
    /*
     * The existing reversal model: a slot is held by any row that EVER
     * awarded (`everAwardedFilter` — active, completed, or award_epoch > 0),
     * the same rule `max_awards_per_user` has always used. A reversal takes
     * the points back; it does not hand the slot to somebody else.
     */
    const inviter = new Types.ObjectId();
    const reversed = friend(inviter);
    const next = friend(inviter);
    const engine = memoryEngine(
      referralQuest2819({
        completionRule: 'first_earning_conversion',
        maxReferrals: 1,
      }),
      [reversed, next],
    );

    // Purchase-only in this quest, so the reversal leaves the friend with no
    // active award here at all — the case where freeing a slot would matter.
    await engine.apply(purchaseOutbox(reversed._id, 'C-reversed'));
    await engine.apply(
      purchaseOutbox(reversed._id, 'C-reversed', {
        eventType: 'reversed',
        version: 2,
      }),
    );
    await engine.apply(signUpOutbox(next._id, inviter));

    expect(
      engine
        .ledger()
        .filter((row) => row.type === 'add')
        .map((row) => String(row.referral_id)),
    ).toEqual([String(reversed._id)]);
  });

  it.each([
    ['no cap', null],
    ['a zero cap', 0],
  ])(
    'given %s on the quest > fails closed and pays no referral',
    async (_label, cap) => {
      // Save and publish refuse a referral quest without a cap. A quest that
      // reaches the consumer without one anyway (older data) pays nothing
      // rather than paying without limit.
      const inviter = new Types.ObjectId();
      const only = friend(inviter);
      const engine = memoryEngine(
        referralQuest2819({ maxReferrals: cap as number | null }),
        [only],
      );

      const outcome = await engine.apply(signUpOutbox(only._id, inviter));

      expect(engine.ledger()).toHaveLength(0);
      // C4: the refusal says the cap is MISSING, not that it was reached. A
      // member with no friends counted was otherwise told "Reward limit
      // reached", and an operator reading the row could not tell a filled
      // cap from a quest nobody configured.
      expect(outcome.effects).toEqual([
        expect.objectContaining({
          cap_reason: 'max_referrals_per_user_missing',
        }),
      ]);
      expect((outcome.effects as MemoryRow[])[0]).not.toHaveProperty(
        'cap_reached',
      );
      expect(engine.progress.rows[0]).toMatchObject({
        cap_reached: false,
        cap_reason: 'max_referrals_per_user_missing',
        active_award: false,
        completed: false,
        current_value: 0,
      });
    },
  );
});

describe('recovery rows only score friends who joined during the quest (#2819)', () => {
  /*
   * Both rescue doors (the phone-verified recovery and the reconciler's
   * attribution repair, which claim credits also reuse) date their row at the
   * moment of rescue. Without this gate a friend who joined months before the
   * quest scores into whichever quest is live when the rescue fires — a
   * historical backfill onto a board that pays prizes.
   */
  const inviter = new Types.ObjectId();
  const joined = (createdAt: unknown, referredBy = inviter.toHexString()) => ({
    _id: new Types.ObjectId(),
    referred_by: referredBy,
    ...(createdAt === undefined ? {} : { createdAt }),
  });
  const rescuedAt = new Date('2026-07-20T00:00:00.000Z');
  const doors = [
    ['phone-verified recovery', buildReferralPhoneVerifiedOutboxDoc],
    ['attribution repair', buildReferralAttributionRepairedOutboxDoc],
  ] as const;

  it.each(doors)(
    'given a %s row for a friend who joined before the quest > pays nothing',
    async (_door, build) => {
      const friend = joined(new Date('2026-06-15T00:00:00.000Z'));
      const engine = memoryEngine(referralQuest2819(), [friend]);
      const row = build({
        userId: friend._id,
        referrerId: inviter,
        occurredAt: rescuedAt,
      });

      await engine.apply(row as unknown as Record<string, unknown>);

      expect(engine.ledger()).toHaveLength(0);
      expect(engine.ingestionStatus(row.source_event_id)).toBe('ignored');
    },
  );

  it.each(doors)(
    'given a %s row for a friend who joined exactly at the start > pays',
    async (_door, build) => {
      const friend = joined(QUEST_START_2819);
      const engine = memoryEngine(referralQuest2819(), [friend]);

      await engine.apply(
        build({
          userId: friend._id,
          referrerId: inviter,
          occurredAt: rescuedAt,
        }) as unknown as Record<string, unknown>,
      );

      expect(engine.ledger().map((row) => row.point)).toEqual([100]);
    },
  );

  it.each(doors)(
    'given a %s row for a friend with no readable join date > pays nothing',
    async (_door, build) => {
      // The join date is the whole rule; guessing it would reopen the door.
      const friend = joined(undefined);
      const engine = memoryEngine(referralQuest2819(), [friend]);

      await engine.apply(
        build({
          userId: friend._id,
          referrerId: inviter,
          occurredAt: rescuedAt,
        }) as unknown as Record<string, unknown>,
      );

      expect(engine.ledger()).toHaveLength(0);
    },
  );

  it.each(doors)(
    'given a %s row naming an inviter the friend does not have > pays nothing',
    async (_door, build) => {
      // A rescue row is queued FROM the stored referred_by. One that names
      // somebody else is not evidence of this referral.
      const friend = joined(IN_WINDOW_2819, new Types.ObjectId().toHexString());
      const engine = memoryEngine(referralQuest2819(), [friend]);

      await engine.apply(
        build({
          userId: friend._id,
          referrerId: inviter,
          occurredAt: rescuedAt,
        }) as unknown as Record<string, unknown>,
      );

      expect(engine.ledger()).toHaveLength(0);
    },
  );

  it('given the original sign-up row > is not held to the rule, its own date already picked the quest', async () => {
    const friend = joined(new Date('2026-06-30T23:59:59.999Z'));
    const engine = memoryEngine(referralQuest2819(), [friend]);

    await engine.apply(signUpOutbox(friend._id, inviter, QUEST_START_2819));

    expect(engine.ledger().map((row) => row.point)).toEqual([100]);
  });
});

describe('both halves of one referral pay once each (#2819 R4)', () => {
  /*
   * The two halves are separate progress rows, each starting at award epoch
   * 0. If their ledger keys did not differ, the purchased half would find the
   * joined half's row under its key: an even task value dedupes silently (the
   * inviter is never paid the second half), and an odd one throws
   * POINT_IDEMPOTENCY_KEY_CONFLICT and poisons the outbox row.
   */
  const run = async (points: number) => {
    const inviter = new Types.ObjectId();
    const friend = {
      _id: new Types.ObjectId(),
      referred_by: inviter.toHexString(),
      createdAt: IN_WINDOW_2819,
    };
    const engine = memoryEngine(
      referralQuest2819({ completionRule: 'first_earning_conversion', points }),
      [friend],
    );
    await engine.apply(signUpOutbox(friend._id, inviter));
    await engine.apply(purchaseOutbox(friend._id, 'C-halves'));
    return engine;
  };

  it('given an even task value > pays both halves under distinct keys', async () => {
    const engine = await run(100);

    const ledger = engine.ledger();
    expect(ledger.map((row) => row.point)).toEqual([50, 50]);
    expect(new Set(ledger.map((row) => row.idempotency_key)).size).toBe(2);
  });

  it('given an odd task value from older data > pays both halves without a key conflict', async () => {
    const engine = await run(101);

    expect(engine.ledger().map((row) => row.point)).toEqual([50, 51]);
  });

  const friendOf = (engine: Awaited<ReturnType<typeof run>>) =>
    engine.progress.rows.find((row) => row.referee_user_id)
      ?.referee_user_id as Types.ObjectId;

  it('given a later transition of the same purchase > the purchased half still pays once', async () => {
    const engine = await run(100);

    await engine.apply(
      purchaseOutbox(friendOf(engine), 'C-halves', {
        eventType: 'approved',
        version: 2,
      }),
    );

    expect(engine.ledger().map((row) => row.point)).toEqual([50, 50]);
  });

  it('given the purchase is reversed > takes back only the purchased half', async () => {
    const engine = await run(100);

    await engine.apply(
      purchaseOutbox(friendOf(engine), 'C-halves', {
        eventType: 'reversed',
        version: 2,
      }),
    );

    const ledger = engine.ledger();
    const purchasedAdd = ledger.find(
      (row) =>
        row.type === 'add' && row.idempotency_key.includes(':stage:purchased'),
    );
    expect(ledger.filter((row) => row.type === 'remove')).toEqual([
      expect.objectContaining({
        point: 50,
        idempotency_key: `${purchasedAdd?.idempotency_key}:compensation`,
      }),
    ]);
  });

  it('keeps the joined half on its historical key', () => {
    // Joined-half and account_created awards already in the ledger keep their
    // keys, so a replay or compensation still finds them.
    expect(
      questAwardIdentity('q1', 'task_ref', 'referrer', 'referee', 'joined'),
    ).toBe(questAwardIdentity('q1', 'task_ref', 'referrer', 'referee'));
    expect(
      questAwardIdentity('q1', 'task_ref', 'referrer', 'referee', 'purchased'),
    ).toBe(
      'quest:q1:task:task_ref:referrer:referrer:referee:referee:stage:purchased',
    );
  });
});

describe("an inviter's word alone earns no quest points (#2819 C2, D1)", () => {
  /*
   * An inviter-reported credit writes `referred_by`, so the friend's cash
   * reaches the inviter, and queues no join points. The purchased half and the
   * rescue rows read `referred_by` too, so without asking how it was set they
   * paid the inviter anyway and spent one of their capped slots on a friend
   * nobody vouched for.
   */
  const inviter = new Types.ObjectId();
  const friendOf = () => ({
    _id: new Types.ObjectId(),
    referred_by: inviter.toHexString(),
    createdAt: IN_WINDOW_2819,
  });
  const claim = (
    friend: { _id: Types.ObjectId },
    decision: { decided_by: string; evidence?: string },
  ) => ({
    _id: new Types.ObjectId(),
    claimant_id: friend._id,
    inviter_id: inviter,
    status: 'approved',
    ...decision,
  });
  const inviterReported = { decided_by: 'auto', evidence: 'inviter_reported' };
  const purchaseQuest = () =>
    referralQuest2819({
      completionRule: 'first_earning_conversion',
      maxReferrals: 1,
    });

  it('given an inviter-reported credit > the purchased half pays nothing and a later link friend still gets the slot', async () => {
    const reported = friendOf();
    const linked = friendOf();
    const engine = memoryEngine(purchaseQuest(), [reported, linked], {
      claims: [claim(reported, inviterReported)],
    });

    await engine.apply(purchaseOutbox(reported._id, 'C-reported'));
    await engine.apply(signUpOutbox(linked._id, inviter));

    expect(
      engine.ledger().map((row) => [String(row.referral_id), row.point]),
    ).toEqual([[String(linked._id), 50]]);
    expect(
      engine.progress.rows.some(
        (row) => String(row.referee_user_id) === String(reported._id),
      ),
    ).toBe(false);
  });

  it.each([
    ['phone-verified recovery', buildReferralPhoneVerifiedOutboxDoc],
    ['attribution repair', buildReferralAttributionRepairedOutboxDoc],
  ] as const)(
    'given an inviter-reported credit > a rescue row from the %s door pays nothing',
    async (_door, build) => {
      // The phone rescue is also held where it is queued; this is the check
      // at the point of payment, which a missed or raced enqueue cannot skip.
      const reported = friendOf();
      const engine = memoryEngine(referralQuest2819(), [reported], {
        claims: [claim(reported, inviterReported)],
      });

      await engine.apply(
        build({
          userId: reported._id,
          referrerId: inviter,
          occurredAt: new Date('2026-07-20T00:00:00.000Z'),
        }) as unknown as Record<string, unknown>,
      );

      expect(engine.ledger()).toHaveLength(0);
    },
  );

  it.each([
    ['an operator approval', { decided_by: 'admin-1' }],
    ['a route credit', { decided_by: 'auto', evidence: 'route' }],
    ['a friend-named credit', { decided_by: 'auto', evidence: 'friend_named' }],
  ])('given %s > the purchased half pays', async (_label, decision) => {
    const credited = friendOf();
    const engine = memoryEngine(purchaseQuest(), [credited], {
      claims: [claim(credited, decision)],
    });

    await engine.apply(purchaseOutbox(credited._id, 'C-evidenced'));

    expect(engine.ledger().map((row) => row.point)).toEqual([50]);
  });

  it('given a purchased half paid before the check > its reversal still takes the points back', async () => {
    // The check refuses NEW referral effects. An award already made for such
    // a friend must stay reversible, or a rejected purchase would leave the
    // inviter holding points for it.
    const reported = friendOf();
    const engine = memoryEngine(purchaseQuest(), [reported], { claims: [] });
    await engine.apply(purchaseOutbox(reported._id, 'C-before'));
    engine.claims?.rows.push(claim(reported, inviterReported));

    await engine.apply(
      purchaseOutbox(reported._id, 'C-before', {
        eventType: 'reversed',
        version: 2,
      }),
    );

    expect(engine.ledger().map((row) => [row.type, row.point])).toEqual([
      ['add', 50],
      ['remove', 50],
    ]);
  });

  /**
   * #4336 slice B2 review M2: C was credited on its own word, then C was
   * merged into K and the friend's `referred_by` moved to K. The claim still
   * names C, and C is K: the friend still earns no quest points.
   */
  describe('the inviter word across a merge (#4336 slice B2 review M2)', () => {
    const merged = () => {
      const kept = {
        _id: new Types.ObjectId(),
        createdAt: IN_WINDOW_2819,
        merged_account_ids: [inviter],
      };
      const closed = { _id: inviter, merged_into_user_id: kept._id };
      const reported = {
        ...friendOf(),
        referred_by: kept._id.toHexString(),
      };
      return { kept, closed, reported };
    };

    it('given the closed account was credited on its own word > a purchase pays the kept account no half', async () => {
      const { kept, closed, reported } = merged();
      const engine = memoryEngine(purchaseQuest(), [reported, closed, kept], {
        claims: [claim(reported, inviterReported)],
      });

      await engine.apply(purchaseOutbox(reported._id, 'C-word-after-merge'));

      expect(engine.ledger()).toEqual([]);
    });

    it('given the closed account was credited on its own word > a rescue row naming the kept account pays nothing', async () => {
      const { kept, closed, reported } = merged();
      const engine = memoryEngine(
        referralQuest2819(),
        [reported, closed, kept],
        {
          claims: [claim(reported, inviterReported)],
        },
      );

      await engine.apply(
        buildReferralPhoneVerifiedOutboxDoc({
          userId: reported._id,
          referrerId: kept._id,
          occurredAt: new Date('2026-07-20T00:00:00.000Z'),
        }) as unknown as Record<string, unknown>,
      );

      expect(engine.ledger()).toHaveLength(0);
    });

    it('control: an operator approved the closed account > the purchase pays the kept account', async () => {
      const { kept, closed, reported } = merged();
      const engine = memoryEngine(purchaseQuest(), [reported, closed, kept], {
        claims: [claim(reported, { decided_by: 'admin-1' })],
      });

      await engine.apply(purchaseOutbox(reported._id, 'C-approved-merge'));

      expect(engine.ledger().map((row) => String(row.user_id))).toEqual([
        kept._id.toHexString(),
      ]);
    });
  });

  it('given a friend with no claim at all, the link itself > the purchased half pays', async () => {
    const linked = friendOf();
    const engine = memoryEngine(purchaseQuest(), [linked], { claims: [] });

    await engine.apply(purchaseOutbox(linked._id, 'C-linked'));

    expect(engine.ledger().map((row) => row.point)).toEqual([50]);
  });

  /**
   * #4336 review round 3 (MR3-4): on a purchase a merge moved to the kept
   * account K, pinned to the closed account C, the inviter's word is read
   * from C's claims (the friend), never from K's (the order's owner).
   */
  describe('a purchase a merge moved to the kept account (review round 3 MR3-4)', () => {
    const movedPurchase = (
      owner: Types.ObjectId,
      pinned: Types.ObjectId,
      conversionId: string,
    ) => {
      const outbox = purchaseOutbox(owner, conversionId);
      (outbox.payload.current as Record<string, unknown>).merged_from_user_id =
        pinned.toHexString();
      return outbox;
    };
    const keptAndClosed = () => {
      const kept = { _id: new Types.ObjectId(), createdAt: IN_WINDOW_2819 };
      const closed = { ...friendOf(), merged_into_user_id: kept._id };
      return { kept, closed };
    };

    it('given C was credited on the inviter word > the moved purchase pays no half', async () => {
      const { kept, closed } = keptAndClosed();
      const engine = memoryEngine(purchaseQuest(), [closed, kept], {
        claims: [claim(closed, inviterReported)],
      });

      await engine.apply(movedPurchase(kept._id, closed._id, 'C-moved-word'));

      expect(engine.ledger()).toEqual([]);
    });

    it('given only K holds an inviter-word claim and C joined by link > the moved purchase pays the half', async () => {
      const { kept, closed } = keptAndClosed();
      const engine = memoryEngine(purchaseQuest(), [closed, kept], {
        claims: [claim(kept, inviterReported)],
      });

      await engine.apply(movedPurchase(kept._id, closed._id, 'C-moved-link'));

      expect(
        engine.ledger().map((row) => [String(row.referral_id), row.point]),
      ).toEqual([[closed._id.toHexString(), 50]]);
    });

    it('control: C credited by an operator > the moved purchase pays the half', async () => {
      const { kept, closed } = keptAndClosed();
      const engine = memoryEngine(purchaseQuest(), [closed, kept], {
        claims: [claim(closed, { decided_by: 'admin-1' })],
      });

      await engine.apply(movedPurchase(kept._id, closed._id, 'C-moved-op'));

      expect(engine.ledger().map((row) => row.point)).toEqual([50]);
    });
  });
});

describe('one referral task per quest produces referral effects (#2819 C3)', () => {
  /*
   * Save and publish now refuse a second enabled friend_referral task, but a
   * quest stored before that rule can still hold two. Each friend then paid
   * once per task, and the cap let the second through because the friend was
   * already counted.
   */
  const inviter = new Types.ObjectId();
  const friendOf = () => ({
    _id: new Types.ObjectId(),
    referred_by: inviter.toHexString(),
    createdAt: IN_WINDOW_2819,
  });
  const questWith = (
    tasks: Array<{ key: string; sort: number; enabled?: boolean }>,
    completionRule:
      'account_created' | 'first_earning_conversion' = 'account_created',
  ) => {
    const quest = referralQuest2819({ completionRule, maxReferrals: 5 });
    const [template] = quest.tasks;
    quest.tasks = tasks.map(({ key, sort, enabled = true }) => ({
      ...template,
      task_key: key,
      sort_order: sort,
      enabled,
    }));
    return quest;
  };
  const paidTasks = (engine: ReturnType<typeof memoryEngine>) =>
    engine
      .ledger()
      .filter((row) => row.type === 'add')
      .map((row) => /:task:([^:]+):/.exec(row.idempotency_key)?.[1]);

  it('given two enabled referral tasks > only the lowest sort_order pays', async () => {
    const friend = friendOf();
    const engine = memoryEngine(
      questWith([
        { key: 'later', sort: 1 },
        { key: 'first', sort: 0 },
      ]),
      [friend],
    );

    await engine.apply(signUpOutbox(friend._id, inviter));

    expect(paidTasks(engine)).toEqual(['first']);
  });

  it('given two tasks with the same sort_order > the one stored first pays', async () => {
    const friend = friendOf();
    const engine = memoryEngine(
      questWith([
        { key: 'stored-first', sort: 0 },
        { key: 'stored-second', sort: 0 },
      ]),
      [friend],
    );

    await engine.apply(signUpOutbox(friend._id, inviter));

    expect(paidTasks(engine)).toEqual(['stored-first']);
  });

  it('given the lower sort_order task is disabled > the enabled one pays', async () => {
    const friend = friendOf();
    const engine = memoryEngine(
      questWith([
        { key: 'disabled', sort: 0, enabled: false },
        { key: 'enabled', sort: 1 },
      ]),
      [friend],
    );

    await engine.apply(signUpOutbox(friend._id, inviter));

    expect(paidTasks(engine)).toEqual(['enabled']);
  });

  it('given a second task that paid before the rule > a reversal still takes its points back, and only the first task pays again', async () => {
    const friend = friendOf();
    const quest = questWith(
      [{ key: 'old', sort: 1 }],
      'first_earning_conversion',
    );
    const engine = memoryEngine(quest, [friend]);
    await engine.apply(signUpOutbox(friend._id, inviter));
    await engine.apply(purchaseOutbox(friend._id, 'C-old'));
    // The operator data that predates the rule: a second enabled task that
    // now outranks the one that paid.
    quest.tasks.unshift({ ...quest.tasks[0], task_key: 'new', sort_order: 0 });

    await engine.apply(
      purchaseOutbox(friend._id, 'C-old', {
        eventType: 'reversed',
        version: 2,
      }),
    );
    await engine.apply(
      purchaseOutbox(friend._id, 'C-again', {
        eventType: 'approved',
        version: 1,
      }),
    );

    const ledger = engine.ledger();
    expect(
      ledger
        .filter((row) => row.type === 'remove')
        .map((row) => [
          /:task:([^:]+):/.exec(row.idempotency_key)?.[1],
          row.point,
        ]),
    ).toEqual([['old', 50]]);
    // A fresh purchase requalifies the purchased half exactly once, on the
    // task that now ranks first. The outranked task, holding no active award
    // any more, stays silent instead of paying it a second time.
    expect(paidTasks(engine)).toEqual(['old', 'old', 'new']);
  });
});

describe('the joined half pays once across quests, counting only real payments (#2819 C6)', () => {
  const inviter = new Types.ObjectId();
  const friendOf = () => ({
    _id: new Types.ObjectId(),
    referred_by: inviter.toHexString(),
    createdAt: IN_WINDOW_2819,
  });
  const splitQuest = (maxReferrals: number | null) =>
    referralQuest2819({
      completionRule: 'first_earning_conversion',
      maxReferrals,
    });
  const paidQuests = (engine: ReturnType<typeof memoryEngine>) =>
    engine
      .ledger()
      .map((row) => /^quest:([^:]+):/.exec(row.idempotency_key)?.[1]);

  it('given an overlapping quest refused the joined half > another quest still pays it', async () => {
    const friend = friendOf();
    const refusing = splitQuest(null);
    const paying = splitQuest(5);
    const engine = memoryEngine([refusing, paying], [friend]);

    await engine.apply(signUpOutbox(friend._id, inviter));

    expect(paidQuests(engine)).toEqual([String(paying._id)]);
  });

  it('given the inviter was at the cap in an overlapping quest > another quest still pays the joined half', async () => {
    const counted = friendOf();
    const friend = friendOf();
    const full = splitQuest(1);
    const open = splitQuest(5);
    const engine = memoryEngine([full, open], [counted, friend]);

    await engine.apply(signUpOutbox(counted._id, inviter));
    await engine.apply(signUpOutbox(friend._id, inviter));

    expect(
      engine
        .ledger()
        .filter((row) => String(row.referral_id) === String(friend._id))
        .map((row) => /^quest:([^:]+):/.exec(row.idempotency_key)?.[1]),
    ).toEqual([String(open._id)]);
  });

  it('given another quest already paid the joined half > it is not paid again', async () => {
    const friend = friendOf();
    const first = splitQuest(5);
    const second = splitQuest(5);
    const engine = memoryEngine([first, second], [friend]);

    await engine.apply(signUpOutbox(friend._id, inviter));

    expect(paidQuests(engine)).toEqual([String(first._id)]);
  });
});

describe('reversing a purchased half paid under the pre-#2819 key (C8)', () => {
  /*
   * R4 moved the purchased half onto its own ledger key. A half paid before
   * that sits under the shared key, and so does its GoGoPass bonus; reversed
   * after deploy, the bonus lookup under the new key found nothing and the
   * bonus stayed with the inviter.
   */
  const bonusAction = 'quest_task_v2_gogopass_bonus';
  const setup = () => {
    const inviter = new Types.ObjectId();
    const friend = {
      _id: new Types.ObjectId(),
      referred_by: inviter.toHexString(),
      createdAt: IN_WINDOW_2819,
    };
    const quest = referralQuest2819({
      completionRule: 'first_earning_conversion',
    });
    const engine = memoryEngine(quest, [friend]);
    const taskKey = quest.tasks[0].task_key;
    const pair = questAwardIdentity(
      String(quest._id),
      taskKey,
      inviter.toHexString(),
      friend._id.toHexString(),
    );
    const ledgerRow = (key: string, point: number, action: string) =>
      engine.points.rows.push({
        _id: new Types.ObjectId(),
        user_id: inviter,
        referral_id: friend._id,
        conversion_id: 0,
        point,
        type: 'add',
        action,
        idempotency_key: key,
      });
    const purchasedProgress = (bonus: number) =>
      engine.progress.rows.push({
        _id: new Types.ObjectId(),
        quest_id: quest._id,
        task_key: taskKey,
        progress_scope_key: referralScopeKey(inviter, friend._id, 'purchased'),
        beneficiary_user_id: inviter,
        referee_user_id: friend._id,
        task_type: 'friend_referral',
        current_value: 1,
        target_value: 1,
        completed: true,
        active_award: true,
        award_epoch: 0,
        active_awarded_points: 50 + bonus,
        active_gogopass_bonus_points: bonus,
        cap_reached: false,
        cap_reason: null,
        config_revision: 1,
      });
    const reverse = () =>
      engine.apply(
        purchaseOutbox(friend._id, 'C-legacy', {
          eventType: 'reversed',
          version: 2,
        }),
      );
    const removals = (action: string) =>
      engine.points.rows
        .filter((row) => row.action === action && row.type === 'remove')
        .map((row) => row.point);
    return { pair, ledgerRow, purchasedProgress, reverse, removals };
  };

  it('given a purchased half and bonus under the old key > the reversal takes both back', async () => {
    const { pair, ledgerRow, purchasedProgress, reverse, removals } = setup();
    ledgerRow(`${pair}:epoch:0`, 50, 'quest_task_v2');
    ledgerRow(`${pair}:epoch:0:gogopass:v1`, 10, bonusAction);
    purchasedProgress(10);

    await reverse();

    expect(removals('quest_task_v2')).toEqual([50]);
    expect(removals(bonusAction)).toEqual([10]);
  });

  it('given a purchased half paid under the new key without a bonus > the joined half bonus on the old key is left alone', async () => {
    const { pair, ledgerRow, purchasedProgress, reverse, removals } = setup();
    ledgerRow(`${pair}:epoch:0`, 50, 'quest_task_v2');
    ledgerRow(`${pair}:epoch:0:gogopass:v1`, 10, bonusAction);
    ledgerRow(`${pair}:stage:purchased:epoch:0`, 50, 'quest_task_v2');
    purchasedProgress(0);

    await reverse();

    expect(removals('quest_task_v2')).toEqual([50]);
    expect(removals(bonusAction)).toEqual([]);
  });

  it('given the old key was shared with an entitled joined half > the purchased reversal takes back no bonus it never recorded', async () => {
    // Before R4 an even purchased half deduped onto the joined half's row, and
    // its bonus key was the joined half's too. Only the bonus this row
    // recorded is its own to take back.
    const { pair, ledgerRow, purchasedProgress, reverse, removals } = setup();
    ledgerRow(`${pair}:epoch:0`, 50, 'quest_task_v2');
    ledgerRow(`${pair}:epoch:0:gogopass:v1`, 10, bonusAction);
    purchasedProgress(0);

    await reverse();

    expect(removals(bonusAction)).toEqual([]);
  });
});

describe('reversing a plain task award pays back its ad double (#4012)', () => {
  /*
   * A spend_target award is the plain task a purchase reversal removes. Its
   * identity is quest:{id}:task:{key}:user:{member} with no referee, so its
   * double is looked up. A referral award never carries a double.
   */
  const TASK_KEY = 'task_spend_4012';
  const TARGET_MINOR = 40000; // 400 THB; the default purchase is 500 THB.
  const DOUBLE_POINTS = 30;
  /*
   * #6921 fix round 1 (H2): the stand-in session has an open transaction
   * attempt, so the service's `mongoTokenFor` accepts it and the real adapter
   * hands this same object to the model stand-ins. `transaction` is not
   * enumerable, so the session still equals the `{ id }` it was.
   */
  const SESSION = Object.defineProperty({ id: 'session-4012' }, 'transaction', {
    value: { isActive: true },
    enumerable: false,
  }) as never;
  const spendQuest = () => ({
    ...referralQuest2819(),
    tasks: [
      {
        task_key: TASK_KEY,
        task_type: 'spend_target',
        target_thb_minor: TARGET_MINOR,
        points: 50,
        sort_order: 0,
        enabled: true,
        notes: '',
      },
    ],
  });

  const setup = () => {
    const quest = spendQuest();
    const engine = memoryEngine(quest as never, []);
    const buyer = new Types.ObjectId();
    const identity = questAwardIdentity(
      String(quest._id),
      TASK_KEY,
      buyer.toHexString(),
    );
    return {
      engine,
      identity,
      approve: () =>
        engine.service.applyOutboxInSession(
          purchaseOutbox(buyer, 'C-4012-spend', {
            eventType: 'approved',
            version: 1,
          }),
          SESSION,
        ),
      reverse: () =>
        engine.service.applyOutboxInSession(
          purchaseOutbox(buyer, 'C-4012-spend', {
            eventType: 'reversed',
            version: 2,
          }),
          SESSION,
        ),
      // The double the rewarded-ad callback mints after the approval.
      seedDouble: () =>
        engine.points.rows.push({
          _id: new Types.ObjectId(),
          user_id: buyer,
          conversion_id: 0,
          point: DOUBLE_POINTS,
          type: 'add',
          action: 'quest_task_ad_double',
          idempotency_key: `ad_double:v1:${identity}`,
        }),
    };
  };

  it('given a doubled spend task > when its purchase is reversed > the double is reversed in the same session and the net is 0', async () => {
    const { engine, identity, approve, reverse, seedDouble } = setup();
    await approve();
    seedDouble();

    await reverse();

    const rowsFor = (key: string) =>
      engine.points.rows.filter((row) => row.idempotency_key === key);
    expect(rowsFor(`${identity}:epoch:0:compensation`)).toEqual([
      expect.objectContaining({ type: 'remove', point: 50 }),
    ]);
    expect(rowsFor(`ad_double:v1:${identity}:compensation`)).toEqual([
      expect.objectContaining({
        conversion_id: 0,
        point: DOUBLE_POINTS,
        type: 'remove',
        action: 'quest_task_ad_double',
      }),
    ]);
    expect(engine.points.findOne).toHaveBeenCalledWith(
      pointLedgerKeyFilter(`ad_double:v1:${identity}`),
      null,
      { session: SESSION },
    );
    // The award's compensation keeps the service's existing bare filter; the
    // double's reversal is written through the indexed key filter. Both are
    // written in the caller's session.
    expect(engine.points.updateOne).toHaveBeenCalledWith(
      { idempotency_key: `${identity}:epoch:0:compensation` },
      expect.anything(),
      expect.objectContaining({ session: SESSION }),
    );
    expect(engine.points.updateOne).toHaveBeenCalledWith(
      pointLedgerKeyFilter(`ad_double:v1:${identity}:compensation`),
      expect.anything(),
      expect.objectContaining({ session: SESSION }),
    );
    const net = engine.points.rows
      .filter((row) => String(row.idempotency_key).includes(identity))
      .reduce(
        (sum, row) => sum + (row.type === 'add' ? 1 : -1) * Number(row.point),
        0,
      );
    expect(net).toBe(0);
  });

  it('given a doubled spend task > when the reversal aborts after the double is taken back > neither reversal stays written', async () => {
    // #6921 fix round 1 (H2): the transaction is modelled on the points
    // stand-in. A row written in SESSION goes with the abort; a row written
    // outside it has committed and stays. A reversal sent without the session
    // would leave its remove row behind while the award it reverses rolls back.
    const { engine, identity, approve, reverse, seedDouble } = setup();
    await approve();
    seedDouble();
    const committed = engine.points.rows.map((row) => ({ ...row }));
    const outside: MemoryRow[] = [];
    const upsert = engine.points.updateOne.getMockImplementation();
    if (!upsert) throw new Error('the points stand-in has no updateOne');
    engine.points.updateOne.mockImplementation(
      async (filter, update, options = {}) => {
        const written = engine.points.rows.length;
        const answer = await upsert(filter, update, options);
        if ((options as { session?: unknown }).session !== SESSION) {
          outside.push(...engine.points.rows.slice(written));
        }
        return answer;
      },
    );
    // The progress write after the award fails: the transaction aborts.
    engine.progress.updateOne.mockRejectedValueOnce(
      Object.assign(new Error('WriteConflict'), { code: 112 }),
    );

    await expect(reverse()).rejects.toThrow('WriteConflict');
    // The double was taken back before the abort.
    expect(engine.points.updateOne).toHaveBeenCalledWith(
      pointLedgerKeyFilter(`ad_double:v1:${identity}:compensation`),
      expect.anything(),
      expect.anything(),
    );
    engine.points.rows.splice(
      0,
      engine.points.rows.length,
      ...committed,
      ...outside,
    );

    expect(
      engine.points.rows
        .filter((row) => String(row.idempotency_key).includes(identity))
        .map((row) => `${String(row.type)}:${String(row.idempotency_key)}`)
        .sort(),
    ).toEqual(
      [`add:${identity}:epoch:0`, `add:ad_double:v1:${identity}`].sort(),
    );
  });

  it('given an undoubled spend task > when its purchase is reversed > no double row or double write is made', async () => {
    const { engine, identity, approve, reverse } = setup();
    await approve();

    await reverse();

    expect(
      engine.points.rows.filter((row) =>
        String(row.idempotency_key).startsWith('ad_double:'),
      ),
    ).toEqual([]);
    expect(
      engine.points.updateOne.mock.calls.filter(([filter]) =>
        String(plainFilter(filter).idempotency_key).startsWith('ad_double:'),
      ),
    ).toEqual([]);
    expect(
      engine.points.rows.filter(
        (row) => row.idempotency_key === `${identity}:epoch:0:compensation`,
      ),
    ).toHaveLength(1);
  });

  it('given a referral award > when its purchase is reversed > the double is never looked up', async () => {
    const inviter = new Types.ObjectId();
    const friend = {
      _id: new Types.ObjectId(),
      referred_by: inviter.toHexString(),
      createdAt: IN_WINDOW_2819,
    };
    const quest = referralQuest2819({
      completionRule: 'first_earning_conversion',
    });
    const engine = memoryEngine(quest, [friend]);
    const taskKey = quest.tasks[0].task_key;
    const pair = questAwardIdentity(
      String(quest._id),
      taskKey,
      inviter.toHexString(),
      friend._id.toHexString(),
    );
    engine.points.rows.push({
      _id: new Types.ObjectId(),
      user_id: inviter,
      referral_id: friend._id,
      conversion_id: 0,
      point: 50,
      type: 'add',
      action: 'quest_task_v2',
      idempotency_key: `${pair}:epoch:0`,
    });
    engine.progress.rows.push({
      _id: new Types.ObjectId(),
      quest_id: quest._id,
      task_key: taskKey,
      progress_scope_key: referralScopeKey(inviter, friend._id, 'purchased'),
      beneficiary_user_id: inviter,
      referee_user_id: friend._id,
      task_type: 'friend_referral',
      current_value: 1,
      target_value: 1,
      completed: true,
      active_award: true,
      award_epoch: 0,
      active_awarded_points: 50,
      active_gogopass_bonus_points: 0,
      cap_reached: false,
      cap_reason: null,
      config_revision: 1,
    });

    await engine.apply(
      purchaseOutbox(friend._id, 'C-4012-referral', {
        eventType: 'reversed',
        version: 2,
      }),
    );

    expect(
      engine.points.rows
        .filter(
          (row) => row.action === 'quest_task_v2' && row.type === 'remove',
        )
        .map((row) => row.point),
    ).toEqual([50]);
    expect(
      engine.points.findOne.mock.calls.filter(([filter]) =>
        String(plainFilter(filter).idempotency_key ?? '').startsWith(
          'ad_double:',
        ),
      ),
    ).toEqual([]);
  });
});

describe('a session without an open transaction is refused, never sent as no session (#6921 L2)', () => {
  it('given a session with no transaction attempt > applyOutboxInSession refuses it before any model call', async () => {
    // Fix round 2 (L-new-1): every model is a trap that records the call
    // and throws. The refusal comes from mongoTokenFor, before the first
    // read; the old fail-open sent the session as none and read on.
    const calls: string[] = [];
    const trap = (name: string) =>
      new Proxy(
        {},
        {
          get: (_target, method) => () => {
            calls.push(`${name}.${String(method)}`);
            throw new Error(`model called: ${name}.${String(method)}`);
          },
        },
      );
    const service = progressServiceFromModels(
      trap('quest'),
      trap('user'),
      trap('membership'),
      trap('point'),
      trap('ingestion'),
      trap('progress'),
      trap('contribution'),
      trap('conversion'),
      {},
      { afterStage: jest.fn().mockResolvedValue(undefined) },
      {},
      trap('claim'),
      undefined,
      trap('brand'),
    );
    const friend = new Types.ObjectId();
    await expect(
      service.applyOutboxInSession(signUpOutbox(friend, new Types.ObjectId()), {
        id: 'no-attempt',
      } as never),
    ).rejects.toThrow('not a MongoDB transaction token');
    expect(calls).toEqual([]);
  });
});

describe('the GoGoPass Quest bonus goes to members only (#2867 F1)', () => {
  /*
   * #2867 lets the bonus lookup find the row the RevenueCat sync writes. An
   * added award then adds a `quest_task_v2_gogopass_bonus` row of 20% of the
   * base, rounded down, under `<base key>:gogopass:v1`, when the
   * beneficiary's membership qualified at the purchase time. The lookup uses
   * the historical filter: an expired membership still pays for a purchase
   * inside a paid period, never for one after it.
   */
  const TASK_KEY = 'task_spend_2867';
  const BASE_POINTS = 52;
  const BONUS_POINTS = 10; // floor(52 * 20 / 100) = floor(10.4)
  const TIER_ID = new Types.ObjectId('65f0c0ffee1234567890abce');
  const PRODUCT_ID = 'gogopass_monthly_thb_v2';
  const GOGOPASS: RevenueCatOptions = {
    acceptedEnvironment: 'production',
    apiBaseUrl: 'https://api.revenuecat.com/v1',
    apiKey: 'secret',
    enabled: true,
    entitlementId: 'gogopass',
    pilotUserIds: [],
    productIds: [PRODUCT_ID],
    purchaseOpensAt: null,
    restoreBehavior: 'keep_original',
    tierId: TIER_ID.toHexString(),
    webhookAuthorization: 'authorization',
    webhookHmacSecret: 'a'.repeat(64),
  };
  const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

  const spendQuest = () => ({
    ...referralQuest2819(),
    tasks: [
      {
        task_key: TASK_KEY,
        task_type: 'spend_target',
        target_thb_minor: 40000, // 400 THB; purchaseOutbox buys 500 THB.
        points: BASE_POINTS,
        sort_order: 0,
        enabled: true,
        notes: '',
      },
    ],
  });

  const paidPeriod = (start: string, end: string): MemoryRow => ({
    start_date: day(start),
    end_date: day(end),
    tier_id: TIER_ID,
    entitlement_id: 'gogopass',
    product_id: PRODUCT_ID,
    environment: 'production',
  });

  /** A row shaped as the RevenueCat sync writes it, verified a minute ago. */
  const membershipOf = (
    userId: Types.ObjectId,
    overrides: MemoryRow = {},
  ): MemoryRow => ({
    _id: new Types.ObjectId(),
    user_id: userId,
    tier_id: TIER_ID,
    source: 'revenuecat',
    status: 'active',
    start_date: day('2026-07-01'),
    end_date: day('2026-08-01'),
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: PRODUCT_ID,
    // Freshness is judged against the award's own clock, new Date().
    last_verified_at: new Date(Date.now() - 60_000),
    provider_entitlement_periods: [paidPeriod('2026-07-01', '2026-08-01')],
    ...overrides,
  });

  /** Approves one 500 THB purchase by `buyer`, made on 2026-07-12. */
  const approvePurchase = async (
    buyer: Types.ObjectId,
    memberships: MemoryRow[],
  ) => {
    const engine = memoryEngine(spendQuest() as never, [], {
      memberships,
      revenueCatOptions: GOGOPASS,
    });
    const outcome = await engine.apply(
      purchaseOutbox(buyer, `C-2867-${buyer.toHexString()}`),
    );
    return { engine, outcome };
  };

  const baseRows = (engine: ReturnType<typeof memoryEngine>) =>
    engine.ledger().map((row) => [String(row.user_id), row.type, row.point]);

  const bonusRows = (engine: ReturnType<typeof memoryEngine>) =>
    engine
      .bonusLedger()
      .map((row) => [
        String(row.user_id),
        row.type,
        row.point,
        row.idempotency_key,
      ]);

  it('given a current GoGoPass member > when a task award is added > a bonus row of 20% of the base, rounded down, is added with it', async () => {
    const buyer = new Types.ObjectId();

    const { engine, outcome } = await approvePurchase(buyer, [
      membershipOf(buyer),
    ]);

    expect(baseRows(engine)).toEqual([
      [buyer.toHexString(), 'add', BASE_POINTS],
    ]);
    expect(bonusRows(engine)).toEqual([
      [
        buyer.toHexString(),
        'add',
        BONUS_POINTS,
        `${engine.ledger()[0].idempotency_key}:gogopass:v1`,
      ],
    ]);
    expect(outcome.effects).toEqual([
      expect.objectContaining({
        ledger_type: 'add',
        points_awarded: BASE_POINTS + BONUS_POINTS,
      }),
    ]);
  });

  it('given a buyer with no membership row > when a task award is added > no bonus row is written', async () => {
    const buyer = new Types.ObjectId();

    // Another member qualifies; the buyer has no row of their own.
    const { engine, outcome } = await approvePurchase(buyer, [
      membershipOf(new Types.ObjectId()),
    ]);

    expect(baseRows(engine)).toEqual([
      [buyer.toHexString(), 'add', BASE_POINTS],
    ]);
    expect(bonusRows(engine)).toEqual([]);
    expect(outcome.effects).toEqual([
      expect.objectContaining({
        ledger_type: 'add',
        points_awarded: BASE_POINTS,
      }),
    ]);
  });

  it('given an expired membership whose paid period covers the purchase > when the award is added later > the bonus is still added', async () => {
    const buyer = new Types.ObjectId();

    const { engine } = await approvePurchase(buyer, [
      membershipOf(buyer, {
        status: 'expired',
        end_date: day('2026-07-20'),
        provider_entitlement_periods: [paidPeriod('2026-07-01', '2026-07-20')],
      }),
    ]);

    expect(bonusRows(engine)).toEqual([
      [
        buyer.toHexString(),
        'add',
        BONUS_POINTS,
        `${engine.ledger()[0].idempotency_key}:gogopass:v1`,
      ],
    ]);
  });

  it('given an expired membership whose paid period ended before the purchase > when the award is added > no bonus row is written', async () => {
    const buyer = new Types.ObjectId();

    const { engine } = await approvePurchase(buyer, [
      membershipOf(buyer, {
        status: 'expired',
        end_date: day('2026-07-05'),
        provider_entitlement_periods: [paidPeriod('2026-06-05', '2026-07-05')],
      }),
    ]);

    expect(baseRows(engine)).toEqual([
      [buyer.toHexString(), 'add', BASE_POINTS],
    ]);
    expect(bonusRows(engine)).toEqual([]);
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
    const service = progressServiceFromModels(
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
    const service = progressServiceFromModels(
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
    const service = progressServiceFromModels(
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

  describe('the approved referral rules mirror for the app (#2586)', () => {
    const previous = process.env.REFERRAL_V2_ENABLED;
    afterEach(() => {
      if (previous === undefined) delete process.env.REFERRAL_V2_ENABLED;
      else process.env.REFERRAL_V2_ENABLED = previous;
    });

    it('given REFERRAL_V2_ENABLED=true > tells the app the rules and the cap', async () => {
      process.env.REFERRAL_V2_ENABLED = 'true';
      const { service, userId } = harness({ maxReferrals: 10, rows: [] });

      const [quest] = await service.getCustomerProgress(
        userId.toHexString(),
        at,
      );

      expect(quest.tasks[0]).toMatchObject({
        referral_rules: 'v2',
        max_referrals_per_user: 10,
      });
    });

    it.each([undefined, 'false', 'TRUE'])(
      'given REFERRAL_V2_ENABLED=%p > the response is exactly as today',
      async (raw) => {
        if (raw === undefined) delete process.env.REFERRAL_V2_ENABLED;
        else process.env.REFERRAL_V2_ENABLED = raw;
        const { service, userId } = harness({ maxReferrals: 10, rows: [] });

        const [quest] = await service.getCustomerProgress(
          userId.toHexString(),
          at,
        );

        expect(quest.tasks[0]).not.toHaveProperty('referral_rules');
        expect(quest.tasks[0]).not.toHaveProperty('max_referrals_per_user');
      },
    );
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

describe('the approved referral rules behind REFERRAL_V2_ENABLED (#2586)', () => {
  /*
   * Owner decisions of 2026-09-29. The inviter earns quest points in two
   * halves, once per friend; the join half waits for a verified phone; the
   * friend must join inside the quest window; a reversed purchase takes that
   * half back and keeps the cap slot; friends in flight when the switch went
   * on stay on the old rules. With the switch off nothing changes.
   */
  const LINE = new Date('2026-07-05T00:00:00.000Z');
  const AFTER_QUEST = new Date('2026-08-15T00:00:00.000Z');
  const PHONE = '+66812345678';
  const inviter = new Types.ObjectId();
  const friendOf = (
    fields: { createdAt?: Date; phone?: boolean } = {},
  ): MemoryRow & { _id: Types.ObjectId } => ({
    _id: new Types.ObjectId(),
    referred_by: inviter.toHexString(),
    createdAt: fields.createdAt ?? IN_WINDOW_2819,
    ...(fields.phone ? { verified_phone_e164: PHONE } : {}),
  });
  const splitQuest = (maxReferrals: number | null = 10) =>
    referralQuest2819({
      completionRule: 'first_earning_conversion',
      maxReferrals,
    });
  const line = async () => LINE;
  const phoneVerifiedRow = (friend: Types.ObjectId, occurredAt: Date) =>
    buildReferralPhoneVerifiedOutboxDoc({
      userId: friend,
      referrerId: inviter,
      occurredAt,
    }) as unknown as Record<string, unknown>;
  const adds = (engine: ReturnType<typeof memoryEngine>) =>
    engine.ledger().filter((row) => row.type === 'add');

  let previousFlag: string | undefined;
  beforeEach(() => {
    previousFlag = process.env.REFERRAL_V2_ENABLED;
    process.env.REFERRAL_V2_ENABLED = 'true';
  });
  afterEach(() => {
    if (previousFlag === undefined) delete process.env.REFERRAL_V2_ENABLED;
    else process.env.REFERRAL_V2_ENABLED = previousFlag;
  });

  describe('rule 7 — a verified phone before the join half pays', () => {
    it('given a new friend with no verified phone > the join half pays nothing yet', async () => {
      const friend = friendOf();
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });
      const row = signUpOutbox(friend._id, inviter);

      await engine.apply(row);

      expect(engine.ledger()).toHaveLength(0);
      expect(engine.progress.rows).toHaveLength(0);
      expect(engine.ingestionStatus(row.source_event_id)).toBe('ignored');
    });

    it('given a new friend who signed up with a verified phone > the join half pays', async () => {
      const friend = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));

      expect(adds(engine).map((row) => row.point)).toEqual([50]);
      expect(adds(engine)[0].idempotency_key).toMatch(
        new RegExp(`:referee:${friend._id.toHexString()}:epoch:0$`),
      );
    });

    it('given the friend verifies their phone after the quest ended > the join half pays into the quest they joined in', async () => {
      const friend = friendOf();
      const quest = splitQuest();
      const engine = memoryEngine(quest, [friend], { v2StartLine: line });

      await engine.apply(signUpOutbox(friend._id, inviter));
      friend.verified_phone_e164 = PHONE;
      await engine.apply(phoneVerifiedRow(friend._id, AFTER_QUEST));

      expect(
        adds(engine).map((row) => [row.point, row.idempotency_key]),
      ).toEqual([
        [
          50,
          `quest:${String(quest._id)}:task:task_friend_referral_2819:referrer:${inviter.toHexString()}:referee:${friend._id.toHexString()}:epoch:0`,
        ],
      ]);
    });

    it('given the phone row, the sign-up row and the phone row again > the join half pays exactly once', async () => {
      const friend = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(phoneVerifiedRow(friend._id, AFTER_QUEST));
      await engine.apply(signUpOutbox(friend._id, inviter));
      await engine.apply(phoneVerifiedRow(friend._id, AFTER_QUEST));

      expect(adds(engine).map((row) => row.point)).toEqual([50]);
    });

    it('does not gate the purchased half on the phone', async () => {
      const friend = friendOf();
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));
      await engine.apply(purchaseOutbox(friend._id, 'C-no-phone'));

      expect(
        adds(engine).map((row) =>
          row.idempotency_key.endsWith(':stage:purchased:epoch:0'),
        ),
      ).toEqual([true]);
    });
  });

  describe('rule 3 — the friend joins inside the quest window', () => {
    it('given a friend who joined before the quest started > a later phone row pays nothing', async () => {
      const friend = friendOf({
        createdAt: new Date('2026-06-20T00:00:00.000Z'),
        phone: true,
      });
      const engine = memoryEngine(splitQuest(), [friend], {
        // A line before the join, so the friend is on the new rules.
        v2StartLine: async () => new Date('2026-06-01T00:00:00.000Z'),
      });

      await engine.apply(phoneVerifiedRow(friend._id, IN_WINDOW_2819));

      expect(engine.ledger()).toHaveLength(0);
    });

    it('given a purchase outside the friend’s own stamped window > the purchased half pays nothing', async () => {
      const friend = { ...friendOf({ phone: true }), referral_window_days: 3 };
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(
        purchaseOutbox(
          friend._id,
          'C-late',
          { eventType: 'approved', version: 1 },
          new Date('2026-07-14T00:00:00.000Z'),
        ),
      );

      expect(engine.ledger()).toHaveLength(0);
    });
  });

  describe('rule 1 — each half pays once per friend', () => {
    it('given two overlapping quests > the purchased half pays in one of them only', async () => {
      const friend = friendOf({ phone: true });
      const first = splitQuest();
      const second = splitQuest();
      const engine = memoryEngine([first, second], [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));
      await engine.apply(purchaseOutbox(friend._id, 'C-overlap'));

      expect(
        adds(engine).map((row) => [
          /^quest:([^:]+):/.exec(row.idempotency_key)?.[1],
          row.idempotency_key.includes(':stage:purchased'),
        ]),
      ).toEqual([
        [String(first._id), false],
        [String(first._id), true],
      ]);
    });

    it('given the closed account was paid the join half and then merged > a phone rescue naming the kept account pays nothing (#4336 B2 review M2)', async () => {
      const friend = friendOf({ phone: true });
      const kept = new Types.ObjectId();
      const closedRow: MemoryRow = { _id: inviter };
      const keptRow: MemoryRow = { _id: kept };
      const engine = memoryEngine(splitQuest(), [friend, closedRow, keptRow], {
        v2StartLine: line,
      });
      await engine.apply(signUpOutbox(friend._id, inviter));
      expect(adds(engine).map((row) => String(row.user_id))).toEqual([
        inviter.toHexString(),
      ]);

      closedRow.merged_into_user_id = kept;
      keptRow.merged_account_ids = [inviter];
      friend.referred_by = kept.toHexString();
      await engine.apply(
        buildReferralPhoneVerifiedOutboxDoc({
          userId: friend._id,
          referrerId: kept,
          occurredAt: IN_WINDOW_2819,
        }) as unknown as Record<string, unknown>,
      );

      expect(adds(engine).map((row) => String(row.user_id))).toEqual([
        inviter.toHexString(),
      ]);
    });

    it('given the closed account was paid the purchased half in another quest and then merged > the kept account is not paid it again', async () => {
      const friend = friendOf({ phone: true });
      const kept = new Types.ObjectId();
      const closedRow: MemoryRow = { _id: inviter };
      const keptRow: MemoryRow = { _id: kept };
      const first = splitQuest();
      const second = splitQuest();
      const engine = memoryEngine(
        [first, second],
        [friend, closedRow, keptRow],
        {
          v2StartLine: line,
        },
      );
      await engine.apply(purchaseOutbox(friend._id, 'C-v2-before'));

      closedRow.merged_into_user_id = kept;
      keptRow.merged_account_ids = [inviter];
      friend.referred_by = kept.toHexString();
      await engine.apply(purchaseOutbox(friend._id, 'C-v2-after'));

      expect(adds(engine).map((row) => String(row.user_id))).toEqual([
        inviter.toHexString(),
      ]);
    });

    it('given the same purchase delivered again and a second purchase > the purchased half pays once', async () => {
      const friend = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(purchaseOutbox(friend._id, 'C-dup'));
      await engine.apply(purchaseOutbox(friend._id, 'C-dup'));
      await engine.apply(
        purchaseOutbox(friend._id, 'C-dup', {
          eventType: 'approved',
          version: 2,
        }),
      );
      await engine.apply(purchaseOutbox(friend._id, 'C-second'));

      expect(adds(engine).map((row) => row.point)).toEqual([50]);
    });
  });

  describe('rule 4 — a reversed purchase takes that half back, the slot stays', () => {
    it('given the purchase is reversed > takes back exactly the purchased half, once', async () => {
      const friend = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));
      await engine.apply(purchaseOutbox(friend._id, 'C-refund'));
      const reversal = purchaseOutbox(friend._id, 'C-refund', {
        eventType: 'reversed',
        version: 2,
      });
      await engine.apply(reversal);
      await engine.apply(reversal);

      const removes = engine.ledger().filter((row) => row.type === 'remove');
      expect(removes.map((row) => [row.point, row.idempotency_key])).toEqual([
        [50, expect.stringMatching(/:stage:purchased:epoch:0:compensation$/)],
      ]);
      // The joined half is untouched.
      const net = engine
        .ledger()
        .reduce(
          (sum, row) => sum + (row.type === 'add' ? row.point : -row.point),
          0,
        );
      expect(net).toBe(50);
    });

    it('given a reversed friend at a cap of 1 > the next friend is still refused', async () => {
      const reversed = friendOf({ phone: true });
      const next = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(1), [reversed, next], {
        v2StartLine: line,
      });

      await engine.apply(purchaseOutbox(reversed._id, 'C-slot'));
      await engine.apply(
        purchaseOutbox(reversed._id, 'C-slot', {
          eventType: 'reversed',
          version: 2,
        }),
      );
      await engine.apply(signUpOutbox(next._id, inviter));

      expect(adds(engine).map((row) => String(row.referral_id))).toEqual([
        String(reversed._id),
      ]);
    });

    /*
     * Founder decision of 2026-10-03: yes to re-earn. After a reversal, a later
     * approved purchase inside the friend's own window pays the purchased half
     * again under the next award epoch, with at most one active half per
     * friend. These two pin the existing epoch:N behaviour either way.
     */
    const legOf = (key: string) => key.replace(/^.*:referee:[0-9a-f]{24}/, '');
    const netOf = (engine: ReturnType<typeof memoryEngine>) =>
      engine
        .ledger()
        .reduce(
          (sum, row) => sum + (row.type === 'add' ? row.point : -row.point),
          0,
        );
    const activePurchasedRows = (engine: ReturnType<typeof memoryEngine>) =>
      engine.progress.rows.filter(
        (row) =>
          String(row.progress_scope_key).endsWith(':stage:purchased') &&
          row.active_award === true,
      );

    it('given the purchase is reversed and a later approved purchase lands inside the window > pays the purchased half again under epoch:1, never two active', async () => {
      const friend = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));
      await engine.apply(purchaseOutbox(friend._id, 'C-1'));
      await engine.apply(
        purchaseOutbox(friend._id, 'C-1', {
          eventType: 'reversed',
          version: 2,
        }),
      );
      const later = purchaseOutbox(
        friend._id,
        'C-2',
        undefined,
        new Date('2026-07-20T00:00:00.000Z'),
      );
      await engine.apply(later);
      // Replaying C-2, and a third purchase while C-2's half is active, add
      // nothing: one active purchased half per friend.
      await engine.apply(later);
      await engine.apply(
        purchaseOutbox(
          friend._id,
          'C-3',
          undefined,
          new Date('2026-07-21T00:00:00.000Z'),
        ),
      );

      expect(
        adds(engine).map((row) => [row.point, legOf(row.idempotency_key)]),
      ).toEqual([
        [50, ':epoch:0'],
        [50, ':stage:purchased:epoch:0'],
        [50, ':stage:purchased:epoch:1'],
      ]);
      const removes = engine.ledger().filter((row) => row.type === 'remove');
      expect(
        removes.map((row) => [row.point, legOf(row.idempotency_key)]),
      ).toEqual([[50, ':stage:purchased:epoch:0:compensation']]);
      expect(netOf(engine)).toBe(100);
      expect(activePurchasedRows(engine)).toHaveLength(1);
    });

    it('given the purchase is reversed and a later approved purchase lands outside the window > pays nothing more', async () => {
      // Joined 10 Jul with a 3-day window: C-1 on 12 Jul counts, C-2 on
      // 14 Jul does not.
      const friend = { ...friendOf({ phone: true }), referral_window_days: 3 };
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));
      await engine.apply(purchaseOutbox(friend._id, 'C-1'));
      await engine.apply(
        purchaseOutbox(friend._id, 'C-1', {
          eventType: 'reversed',
          version: 2,
        }),
      );
      await engine.apply(
        purchaseOutbox(
          friend._id,
          'C-2',
          undefined,
          new Date('2026-07-14T00:00:00.000Z'),
        ),
      );

      expect(
        adds(engine).map((row) => [row.point, legOf(row.idempotency_key)]),
      ).toEqual([
        [50, ':epoch:0'],
        [50, ':stage:purchased:epoch:0'],
      ]);
      expect(netOf(engine)).toBe(50);
      expect(activePurchasedRows(engine)).toHaveLength(0);
    });
  });

  describe('rule 6 — the per-inviter cap and its lock', () => {
    it('takes the inviter lock inside the award, before counting the cap', async () => {
      const friend = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));

      expect(engine.userModel.updateOne).toHaveBeenCalledWith(
        { _id: inviter, merged_into_user_id: null },
        { $inc: { quest_task_award_lock_seq: 1 } },
        { session: undefined },
      );
    });

    it('given a cap of 10 > the eleventh friend earns nothing', async () => {
      const friends = Array.from({ length: 11 }, () =>
        friendOf({ phone: true }),
      );
      const engine = memoryEngine(splitQuest(10), friends, {
        v2StartLine: line,
      });

      for (const friend of friends) {
        await engine.apply(signUpOutbox(friend._id, inviter));
      }

      expect(adds(engine)).toHaveLength(10);
      expect(engine.progress.rows[10]).toMatchObject({
        cap_reached: true,
        cap_reason: 'max_referrals_per_user',
      });
    });
  });

  describe('rule 5 — friends in flight keep the old rules', () => {
    it('given a friend who joined before the start line > the join half pays without a phone', async () => {
      const joinedAt = new Date('2026-07-03T00:00:00.000Z');
      const friend = friendOf({ createdAt: joinedAt });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(signUpOutbox(friend._id, inviter, joinedAt));

      expect(adds(engine).map((row) => row.point)).toEqual([50]);
    });

    it('given no start line has been drawn > everyone keeps the old rules', async () => {
      const friend = friendOf();
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: async () => null,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));

      expect(adds(engine).map((row) => row.point)).toEqual([50]);
    });

    it('given the start line cannot be read > the event fails and is retried rather than judged', async () => {
      const friend = friendOf();
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: async () => {
          throw new Error('mongo down');
        },
      });

      await expect(
        engine.apply(signUpOutbox(friend._id, inviter)),
      ).rejects.toThrow('mongo down');
      expect(engine.ledger()).toHaveLength(0);
    });
  });

  describe('with the switch off, behaviour is identical to today', () => {
    const off = (raw: string | undefined) => {
      if (raw === undefined) delete process.env.REFERRAL_V2_ENABLED;
      else process.env.REFERRAL_V2_ENABLED = raw;
    };

    it.each([undefined, 'false', 'TRUE', '1'])(
      'given REFERRAL_V2_ENABLED=%p > a new friend with no phone still earns the join half',
      async (raw) => {
        off(raw);
        const friend = friendOf();
        const engine = memoryEngine(splitQuest(), [friend], {
          v2StartLine: line,
        });

        await engine.apply(signUpOutbox(friend._id, inviter));

        expect(adds(engine).map((row) => row.point)).toEqual([50]);
      },
    );

    it('given the switch is off > a phone row dated after the quest pays nothing, as today', async () => {
      off(undefined);
      const friend = friendOf({ phone: true });
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: line,
      });

      await engine.apply(phoneVerifiedRow(friend._id, AFTER_QUEST));

      expect(engine.ledger()).toHaveLength(0);
    });

    it('given the switch is off > two overlapping quests each pay the purchased half, as today', async () => {
      off(undefined);
      const friend = friendOf({ phone: true });
      const engine = memoryEngine([splitQuest(), splitQuest()], [friend], {
        v2StartLine: line,
      });

      await engine.apply(purchaseOutbox(friend._id, 'C-overlap-off'));

      expect(adds(engine)).toHaveLength(2);
    });

    it('given the switch is off > the start line is never read', async () => {
      off(undefined);
      const friend = friendOf();
      const startLine = jest.fn(line);
      const engine = memoryEngine(splitQuest(), [friend], {
        v2StartLine: startLine,
      });

      await engine.apply(signUpOutbox(friend._id, inviter));
      await engine.apply(purchaseOutbox(friend._id, 'C-off'));

      expect(startLine).not.toHaveBeenCalled();
    });

    /*
     * The port pin (2026-10-20): with the switch off, one friend's whole life
     * (join without a phone, approved purchase, reversal, later purchase)
     * posts exactly the ledger main posted before the port: the same points,
     * the same keys, the same quest. This spec passes against main's service.
     */
    it.each([undefined, 'false'])(
      'given REFERRAL_V2_ENABLED=%p > the join half, the purchased half, the reversal and the re-earn post exactly the ledger they did before the port',
      async (raw) => {
        off(raw);
        const friend = friendOf();
        const quest = splitQuest();
        const engine = memoryEngine(quest, [friend], { v2StartLine: line });
        const keyPrefix = `quest:${String(quest._id)}:task:task_friend_referral_2819:referrer:${inviter.toHexString()}:referee:${friend._id.toHexString()}`;

        await engine.apply(signUpOutbox(friend._id, inviter));
        await engine.apply(purchaseOutbox(friend._id, 'C-pin'));
        await engine.apply(
          purchaseOutbox(friend._id, 'C-pin', {
            eventType: 'reversed',
            version: 2,
          }),
        );
        await engine.apply(
          purchaseOutbox(
            friend._id,
            'C-pin-2',
            undefined,
            new Date('2026-07-20T00:00:00.000Z'),
          ),
        );

        expect(
          engine
            .ledger()
            .map((row) => [row.type, row.point, row.idempotency_key]),
        ).toEqual([
          ['add', 50, `${keyPrefix}:epoch:0`],
          ['add', 50, `${keyPrefix}:stage:purchased:epoch:0`],
          ['remove', 50, `${keyPrefix}:stage:purchased:epoch:0:compensation`],
          ['add', 50, `${keyPrefix}:stage:purchased:epoch:1`],
        ]);
        expect(
          engine
            .ledger()
            .every((row) => String(row.user_id) === String(inviter)),
        ).toBe(true);
      },
    );
  });
});
