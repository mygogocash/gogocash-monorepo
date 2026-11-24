import { ForbiddenException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  PAYOUT_PARITY_CASES,
  PAYOUT_PARITY_FEE,
  payoutNewOf,
  sumAccumulator,
} from '../../test-support/payout-new-evaluator';
import { buildConversionOfferLookupVariables } from '../../withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from '../../withdraw/conversion-payout-stages';
import { cutMoneyToMinor } from '../../withdraw/cut-money';
import { resolveMaxCapEnforceFrom } from '../../withdraw/withdraw-conversion-cap';
import {
  WITHDRAW_KNOWN_STATUSES,
  isUnsentReservedWithdrawStatus,
} from '../../withdraw/withdraw-status';
import { HQ_ACCESS as HQ } from '../scope/admin-geo-scope';
import {
  MongoDashboardEngagementAdapter,
  buildQuestCountsPipeline,
} from './dashboard-engagement.mongo.adapter';
import { MongoDashboardMembersAdapter } from './dashboard-members.mongo.adapter';
import { MongoDashboardMoneyAdapter } from './dashboard-money.mongo.adapter';
import { DashboardService, questCountsFromFacet } from './dashboard.service';

describe('DashboardService response contract', () => {
  const userModel = {
    countDocuments: jest.fn(),
    aggregate: jest.fn(),
    distinct: jest.fn(),
  };
  const myCashbackModel = {
    countDocuments: jest.fn(),
  };
  const conversionModel = {
    aggregate: jest.fn(),
    distinct: jest.fn(),
  };
  const withdrawModel = {
    aggregate: jest.fn(),
    countDocuments: jest.fn(),
    distinct: jest.fn(),
  };
  const questModel = {
    aggregate: jest.fn(),
  };
  const deeplinkModel = {
    aggregate: jest.fn(),
    distinct: jest.fn(),
  };
  const offerModel = {
    aggregate: jest.fn(),
  };
  const favoriteOfferModel = {
    aggregate: jest.fn(),
  };
  const pointModel = {
    aggregate: jest.fn(),
    distinct: jest.fn(),
  };
  const cacheManager = {
    get: jest.fn(),
    set: jest.fn(),
  };

  let service: DashboardService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-18T12:00:00.000Z'));
    jest.clearAllMocks();
    // Default: no quest campaigns. Individual tests override with a facet.
    questModel.aggregate.mockResolvedValue([{}]);
    userModel.aggregate.mockResolvedValue([{}]);
    // Default: no deeplink clicks. Click-flow tests override the facet.
    deeplinkModel.aggregate.mockResolvedValue([{}]);
    offerModel.aggregate.mockResolvedValue([{}]);
    favoriteOfferModel.aggregate.mockResolvedValue([]);
    pointModel.aggregate.mockResolvedValue([{}]);
    // Default: no distinct activity anywhere and a cold growth_truth cache.
    // Growth-metric tests override the legs they exercise.
    userModel.countDocuments.mockResolvedValue(0);
    userModel.distinct.mockResolvedValue([]);
    conversionModel.distinct.mockResolvedValue([]);
    withdrawModel.distinct.mockResolvedValue([]);
    // Default: no withdrawal rows, for the status buckets and (#4965) the
    // bank-details read. Tests that need rows queue them with Once.
    withdrawModel.aggregate.mockResolvedValue([]);
    deeplinkModel.distinct.mockResolvedValue([]);
    pointModel.distinct.mockResolvedValue([]);
    cacheManager.get.mockResolvedValue(undefined);
    cacheManager.set.mockResolvedValue(undefined);
    service = new DashboardService(
      new MongoDashboardMembersAdapter(
        userModel as never,
        myCashbackModel as never,
        deeplinkModel as never,
        conversionModel as never,
        pointModel as never,
        withdrawModel as never,
      ),
      new MongoDashboardMoneyAdapter(
        conversionModel as never,
        withdrawModel as never,
      ),
      new MongoDashboardEngagementAdapter(
        questModel as never,
        deeplinkModel as never,
        offerModel as never,
        favoriteOfferModel as never,
        pointModel as never,
      ),
      cacheManager as never,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the user-count names consumed by Admin', async () => {
    userModel.countDocuments.mockResolvedValueOnce(11);
    myCashbackModel.countDocuments.mockResolvedValueOnce(7);

    await expect(service.getStats()).resolves.toEqual({
      gogocashUsers: 11,
      mycashbackUsers: 7,
    });
  });

  it('returns the flat summary shape consumed by Admin', async () => {
    conversionModel.aggregate.mockResolvedValueOnce([
      { count: 3, totalPayout: 45.5, totalSaleAmount: 500 },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      {
        _id: 'pending',
        count: 2,
        totalAmount: 300,
        oldestAt: new Date('2026-07-15T08:00:00.000Z'),
        pendingOver48h: 1,
      },
      { _id: 'completed', count: 1, totalAmount: 200 },
      { _id: 'rejected', count: 1, totalAmount: 50 },
    ]);

    await expect(service.getSummary()).resolves.toEqual({
      currency: 'THB',
      conversionCount: 3,
      conversionTotalPayout: 45.5,
      conversionTotalSaleAmount: 500,
      lastUpdated: '2026-07-18T12:00:00.000Z',
      withdrawByStatus: {
        pending: {
          count: 2,
          total: 300,
          oldestAt: '2026-07-15T08:00:00.000Z',
        },
        approved: { count: 1, total: 200 },
        rejected: { count: 1, total: 0 },
      },
    });

    expect(conversionModel.aggregate).toHaveBeenCalledWith([
      {
        $match: {
          quest_synthetic_reward: { $ne: true },
          offer_name: { $ne: 'reward_conversion_quest' },
        },
      },
      expect.any(Object),
    ]);
    expect(withdrawModel.aggregate).toHaveBeenCalledWith([
      { $match: { currency: 'THB' } },
      expect.objectContaining({
        $group: expect.objectContaining({
          _id: { $toLower: { $ifNull: ['$status', 'unknown'] } },
        }),
      }),
    ]);
  });

  it('returns the complete insights shape with real core aggregates', async () => {
    userModel.countDocuments
      .mockResolvedValueOnce(11)
      .mockResolvedValueOnce(9)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    myCashbackModel.countDocuments
      .mockResolvedValueOnce(7)
      .mockResolvedValueOnce(6)
      .mockResolvedValueOnce(1);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        currentTotals: [{ count: 2, totalPayout: 30, totalSaleAmount: 300 }],
        priorTotals: [{ count: 1, totalPayout: 10, totalSaleAmount: 100 }],
        byStatus: [
          { _id: 'approved', count: 1 },
          { _id: 'pending', count: 1 },
        ],
        topOffers: [
          {
            _id: {
              offerId: 101,
              networkId: 'involve',
              providerAccount: 'default',
            },
            latest: {
              offerName: 'Example Store',
              merchantId: 501,
            },
            conversions: 2,
            gmv: 300,
            payout: 30,
          },
        ],
        networkBreakdown: [
          {
            _id: 'involve',
            offerIds: [101],
            conversions: 2,
            gmv: 300,
            payout: 30,
          },
        ],
        currencyBreakdown: [
          { _id: 'THB', conversions: 2, gmv: 300, payout: 30 },
        ],
        dataQuality: [
          {
            attributedCount: 0,
            latestConversionAt: new Date('2026-07-17T10:00:00.000Z'),
          },
        ],
        timeSeries: [
          {
            _id: '2026-07-17',
            count: 2,
            totalPayout: 30,
            totalSaleAmount: 300,
          },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      {
        _id: 'pending',
        count: 2,
        totalAmount: 300,
        netAmount: 290,
        oldestAt: new Date('2026-07-15T08:00:00.000Z'),
        pendingUnder24h: 0,
        pending24To48h: 1,
        pendingOver48h: 1,
      },
      {
        _id: 'approved',
        count: 3,
        totalAmount: 400,
        netAmount: 380,
        feeAmount: 20,
      },
      { _id: 'rejected', count: 1, totalAmount: 50 },
    ]);
    userModel.aggregate.mockResolvedValueOnce([
      {
        timeSeries: [{ _id: '2026-07-17', users: 2 }],
        providers: [{ _id: 'google', users: 8 }],
        countries: [{ _id: 'Thailand', users: 10 }],
      },
    ]);
    deeplinkModel.aggregate.mockResolvedValueOnce([
      {
        timeSeries: [{ _id: '2026-07-17', clicks: 5 }],
        summary: [
          {
            clicks: 5,
            uniqueUsers: 3,
            latestClickAt: new Date('2026-07-17T11:00:00.000Z'),
          },
        ],
        topOffers: [
          {
            _id: { source: 'involve', offerId: 101, merchantId: 501 },
            offerName: 'Example Store',
            clicks: 5,
          },
        ],
      },
    ]);
    offerModel.aggregate.mockResolvedValueOnce([
      {
        health: [
          {
            total: 10,
            live: 8,
            disabled: 2,
            missingBanner: 2,
            missingTrackingLink: 0,
            missingCommission: 1,
            // #1835. Deliberately different from `live`: the merchant-authority
            // pair is measured over ACTIVE_OFFER_FILTER, which is narrower than
            // "not disabled". A fixture where the two agreed would hide a
            // mapping that read the wrong accumulator.
            mintableOffers: 7,
            missingMerchantDomains: 3,
          },
        ],
        sources: [{ _id: 'involve', total: 10, live: 8 }],
        categories: [{ _id: 'Shopping', total: 6, live: 5 }],
        media: [
          { logo_mobile: 'https://media.gogocash.co/brands/example.webp' },
          {},
        ],
      },
    ]);
    favoriteOfferModel.aggregate.mockResolvedValueOnce([
      {
        offerId: 'offer-101',
        offerName: 'Example Store',
        favorites: 4,
      },
    ]);
    pointModel.aggregate.mockResolvedValueOnce([
      {
        summary: [{ events: 3, pointsIssued: 25, uniqueEarners: 2 }],
        byCategory: [
          { _id: 'purchase', events: 2, pointsIssued: 20 },
          { _id: 'social', events: 1, pointsIssued: 5 },
        ],
        revoked: [{ events: 1, points: 5 }],
      },
    ]);
    // Quest campaign schedule counts: 4 live now, 2 scheduled, 5 ended,
    // 6 overlapping the selected window, 11 total.
    questModel.aggregate.mockResolvedValueOnce([
      {
        total: [{ n: 11 }],
        live: [{ n: 4 }],
        scheduled: [{ n: 2 }],
        ended: [{ n: 5 }],
        overlapping: [{ n: 6 }],
      },
    ]);

    const result = await service.getInsights('30d');

    expect(result).toMatchObject({
      lastUpdated: '2026-07-18T12:00:00.000Z',
      range: '30d',
      currency: 'THB',
      availability: {
        clicks: { available: true, reason: expect.any(String) },
        commissionHealth: { available: false, reason: expect.any(String) },
        // Engagement/attribution analytics stay unavailable — only schedule
        // counts are wired. This gates the deep quest analytics section.
        quests: { available: false, reason: expect.any(String) },
      },
      kpis: {
        current: {
          gogocashUsers: 11,
          mycashbackUsers: 7,
          conversionCount: 2,
          conversionTotalPayout: 30,
          conversionTotalSaleAmount: 300,
        },
        prior: {
          gogocashUsers: 9,
          mycashbackUsers: 6,
          conversionCount: 1,
          conversionTotalPayout: 10,
          conversionTotalSaleAmount: 100,
        },
        newUsersInPeriod: 2,
      },
      withdrawByStatus: {
        pending: {
          count: 2,
          total: 300,
          oldestAt: '2026-07-15T08:00:00.000Z',
        },
        approved: { count: 3, total: 400 },
        rejected: { count: 1, total: 0 },
      },
      withdrawMetrics: {
        approvalRatePct: 75,
        pendingOver48hCount: 1,
        rejectedSharePct: 25,
      },
      growth: {
        newGoGoCashUsers: 2,
        newMyCashbackReach: 1,
        registrations: [{ date: '2026-07-17', users: 2 }],
        providerMix: [{ provider: 'google', users: 8 }],
        countryMix: [{ country: 'Thailand', users: 10 }],
      },
      conversionHealth: {
        approvedRatePct: 50,
        pendingRatePct: 50,
        rejectedRatePct: 0,
        latestConversionAt: '2026-07-17T10:00:00.000Z',
        attributedConversions: 0,
        attributionCoveragePct: 0,
      },
      currencyBreakdown: [
        { currency: 'THB', conversions: 2, gmv: 300, payout: 30 },
      ],
      intent: {
        clicks: 5,
        uniqueClickers: 3,
        latestClickAt: '2026-07-17T11:00:00.000Z',
        topClickedOffers: [
          expect.objectContaining({
            offerName: 'Example Store',
            clicks: 5,
          }),
        ],
        topFavoritedOffers: [
          {
            offerId: 'offer-101',
            offerName: 'Example Store',
            favorites: 4,
          },
        ],
      },
      rewards: {
        events: 3,
        pointsIssued: 25,
        uniqueEarners: 2,
        revokedEvents: 1,
        pointsRevoked: 5,
      },
      catalogHealth: {
        totalOffers: 10,
        liveOffers: 8,
        disabledOffers: 2,
        missingLogo: 1,
        missingBanner: 2,
        // #1835 — mapped from their own accumulators, not from `live`.
        mintableOffers: 7,
        missingMerchantDomains: 3,
      },
      withdrawQueue: {
        pendingAgeBuckets: {
          under24h: 0,
          from24To48h: 1,
          over48h: 1,
        },
        pendingGross: 300,
        pendingNet: 290,
        approvedGross: 400,
        approvedNet: 380,
        feesCollected: 20,
      },
      dataQuality: {
        level: 'limited',
        attributionCoveragePct: 0,
        unknownConversionStatuses: 0,
        unknownWithdrawalStatuses: 0,
      },
      conversionsByStatus: { approved: 1, pending: 1 },
      payoutRatio: 0.1,
      topOffers: [
        {
          offerId: 101,
          offerName: 'Example Store',
          merchantId: 501,
          networkId: 'involve',
          providerAccount: 'default',
          conversions: 2,
          gmv: 300,
          payout: 30,
          currency: 'THB',
        },
      ],
      networkBreakdown: [
        {
          networkId: 'involve',
          networkName: 'Involve Asia',
          offersCount: 1,
          conversions: 2,
          gmv: 300,
          payout: 30,
          currency: 'THB',
        },
      ],
      commissionHealth: {
        missingAdminCap: 0,
        missingPartnerCap: 0,
        adminOverPartner: 0,
      },
    });
    expect(result.statistics.day).toEqual({
      categories: ['2026-07-17'],
      series: [
        { name: 'Clicks', data: [5] },
        { name: 'Conversions', data: [2] },
        { name: 'Sale Amount', data: [300] },
        { name: 'Estimated Earnings', data: [30] },
      ],
      description: 'Daily conversion activity for the selected 30d range',
    });
    expect(result.quests).toMatchObject({
      totalQuests: 11,
      liveNow: 4,
      scheduled: 2,
      ended: 5,
      overlappingSelectedRange: 6,
      rows: [],
      timeline: [],
      leaderboardPreview: null,
    });
    const favoritePipeline = favoriteOfferModel.aggregate.mock.calls[0][0];
    // #5540: 30d at 19:00 on 18/07 in Bangkok runs from 00:00 on 19/06.
    expect(favoritePipeline[0]).toEqual({
      $match: {
        createdAt: {
          $gte: new Date('2026-06-18T17:00:00.000Z'),
          $lte: new Date('2026-07-18T12:00:00.000Z'),
        },
      },
    });
    const pointFacet = pointModel.aggregate.mock.calls[0][0][2].$facet;
    expect(pointFacet.summary[0]).toEqual({ $match: { type: 'add' } });
    expect(pointFacet.byCategory[0]).toEqual({ $match: { type: 'add' } });
    expect(pointFacet.revoked[0]).toEqual({ $match: { type: 'remove' } });
    // #3100 slice 3: a balance-only purchase credit is still a purchase.
    expect(
      pointModel.aggregate.mock.calls[0][0][1].$project.category.$switch
        .branches[0].case,
    ).toEqual({ $in: ['$action', ['purchase', 'purchase_balance_only']] });
    const offerPipeline = JSON.stringify(offerModel.aggregate.mock.calls[0][0]);
    for (const field of [
      '"logo_desktop"',
      '"logo_mobile"',
      '"logo_circle"',
      '"logo"',
    ]) {
      expect(offerPipeline).toContain(field);
    }

    expect(Object.keys(result).sort()).toEqual(
      [
        'alerts',
        'availability',
        // #4965: the requests waiting on member bank details, per currency.
        'awaitingPayoutDetailsByCurrency',
        'commissionHealth',
        'conversionHealth',
        'conversionsByStatus',
        'currency',
        'currencyBreakdown',
        'dataQuality',
        'catalogHealth',
        'growth',
        // Additive server-side growth metrics (proposed definitions, founder
        // sign-off pending). Key is always present on the object; undefined
        // (computation failure) disappears at JSON serialization.
        'growth_truth',
        'insightSummary',
        'intent',
        'kpis',
        'lastUpdated',
        'networkBreakdown',
        'payoutRatio',
        'period',
        'priorCurrencyBreakdown',
        'quests',
        'range',
        'rewards',
        'statistics',
        'topOffers',
        'withdrawByStatus',
        'withdrawMetrics',
        'withdrawQueue',
      ].sort(),
    );

    /*
     * #1835. Both numbers are asserted together because the pair is the point:
     * a numerator beside a hardcoded or borrowed denominator would keep
     * reading "3 of 8" after the catalogue changed. Severity is `medium`, not
     * the `low` its neighbour catalog-media-gaps uses — an offer with no
     * reviewed authority rejects product links, which is a money-path failure
     * rather than a presentation gap.
     */
    const authorityAlert = result.alerts.find(
      (alert) => alert.id === 'catalog-merchant-authority-gap',
    );
    expect(authorityAlert).toMatchObject({
      category: 'catalog',
      severity: 'medium',
      href: '/brands',
      body: expect.stringContaining('3 of 7'),
    });
    /*
     * The body must never name preview_url. This count spans every source, and
     * accesstrade's fallback is deliberately `[]` — pointing that operator at
     * preview_url sends them to the one field the mint refuses to read for
     * their source.
     */
    expect(authorityAlert?.body).not.toMatch(/preview_url/);
  });

  it('counts mintable offers with the same cashback guard as ACTIVE_OFFER_FILTER (#2874)', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    await service.getInsights('30d');

    const offerPipeline = JSON.stringify(offerModel.aggregate.mock.calls[0][0]);
    // `$ne` on a missing field is true in an aggregation too, so absent and
    // `true` both still count as mintable; only `false` is excluded.
    expect(offerPipeline).toContain('{"$ne":["$cashback_allowed",false]}');
  });

  it('surfaces first-party deeplink clicks in the statistics series and marks clicks available', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        timeSeries: [
          {
            _id: '2026-07-17',
            count: 2,
            totalPayout: 30,
            totalSaleAmount: 300,
          },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);
    // 2026-07-16 has clicks but no conversion (click-through, no purchase yet);
    // 2026-07-17 has both. The chart must span the union of the two date sets.
    deeplinkModel.aggregate.mockResolvedValueOnce([
      {
        timeSeries: [
          { _id: '2026-07-16', clicks: 3 },
          { _id: '2026-07-17', clicks: 5 },
        ],
      },
    ]);

    const result = await service.getInsights('30d');

    expect(result.availability.clicks).toEqual({
      available: true,
      reason: expect.any(String),
    });
    expect(result.statistics.day).toEqual({
      categories: ['2026-07-16', '2026-07-17'],
      series: [
        { name: 'Clicks', data: [3, 5] },
        { name: 'Conversions', data: [0, 2] },
        { name: 'Sale Amount', data: [0, 300] },
        { name: 'Estimated Earnings', data: [0, 30] },
      ],
      description: 'Daily conversion activity for the selected 30d range',
    });

    // The pipeline narrows with $elemMatch before the $unwind, then buckets by
    // Asia/Bangkok calendar day to align with the conversion series.
    const pipeline = deeplinkModel.aggregate.mock.calls[0][0];
    expect(pipeline[0].$match.click_date.$elemMatch).toEqual({
      $gte: new Date('2026-06-18T17:00:00.000Z'),
      $lte: new Date('2026-07-18T12:00:00.000Z'),
    });
    expect(pipeline).toContainEqual({ $unwind: '$click_date' });
    const group = pipeline[4].$facet.timeSeries[0].$group;
    expect(group._id.$dateToString.timezone).toBe('+07:00');
    expect(group.clicks).toEqual({ $sum: 1 });
  });

  it('uses an indexed commercial scope before the facet and keeps all-currency counts while restricting THB money to eligible statuses', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        currentTotals: [{ count: 2, totalPayout: 25, totalSaleAmount: 250 }],
        priorTotals: [],
        byStatus: [{ _id: 'rejected', count: 1 }],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('30d');
    const pipeline = conversionModel.aggregate.mock.calls[0][0];
    // #5540: the period before starts at 00:00 on 20/05 in Bangkok.
    const expectedPriorFrom = new Date('2026-05-19T17:00:00.000Z');

    expect(pipeline[0]).toEqual({
      $match: {
        quest_synthetic_reward: { $ne: true },
        offer_name: { $ne: 'reward_conversion_quest' },
        datetime_conversion: {
          $gte: expectedPriorFrom,
          $lte: new Date('2026-07-18T12:00:00.000Z'),
        },
      },
    });
    expect(pipeline[1]).toHaveProperty('$project');
    expect(pipeline[1].$project).not.toHaveProperty('raw');
    expect(pipeline[2]).toHaveProperty('$facet');

    const facet = pipeline[2].$facet;
    expect(facet.currentTotals[0]).toEqual({
      $match: {
        datetime_conversion: {
          $gte: new Date('2026-06-18T17:00:00.000Z'),
          $lte: new Date('2026-07-18T12:00:00.000Z'),
        },
      },
    });
    // Like for like: the same dates a period earlier, up to 19:00 on 18/06.
    expect(facet.priorTotals[0]).toEqual({
      $match: {
        datetime_conversion: {
          $gte: expectedPriorFrom,
          $lte: new Date('2026-06-18T12:00:00.000Z'),
        },
      },
    });
    expect(facet.currentTotals[1].$group.count).toEqual({ $sum: 1 });
    const moneyExpression = JSON.stringify(
      facet.currentTotals[1].$group.totalPayout,
    );
    expect(moneyExpression).toContain('currency');
    expect(moneyExpression).toContain('THB');
    expect(moneyExpression).toContain('approved');
    expect(moneyExpression).toContain('pending');
    expect(moneyExpression).toContain('paid');
    expect(moneyExpression).not.toContain('reversed');
    expect(result.conversionsByStatus).toEqual({ rejected: 1 });
    expect(result.kpis.current).toMatchObject({
      conversionCount: 2,
      conversionTotalPayout: 25,
      conversionTotalSaleAmount: 250,
    });

    const topOfferGroup = facet.topOffers.find(
      (stage: Record<string, unknown>) => '$group' in stage,
    ).$group;
    expect(topOfferGroup._id).toEqual({
      networkId: expect.any(Object),
      providerAccount: expect.any(Object),
      offerId: '$offer_id',
    });
    expect(topOfferGroup.latest).toHaveProperty('$top');
    expect(topOfferGroup).not.toHaveProperty('offerName');
    expect(facet.timeSeries[1].$group._id.$dateToString.timezone).toBe(
      '+07:00',
    );
    const withdrawGroup = withdrawModel.aggregate.mock.calls[0][0][1].$group;
    expect(withdrawGroup.pendingOver48h).toBeDefined();
    expect(JSON.stringify(withdrawGroup.pendingOver48h)).toContain(
      '2026-07-16T12:00:00.000Z',
    );
  });

  it('keeps mixed-currency commercial counts while summing only eligible THB money', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        currentTotals: [{ count: 4, totalPayout: 30, totalSaleAmount: 300 }],
        byStatus: [
          { _id: 'approved', count: 2 },
          { _id: 'pending', count: 1 },
          { _id: 'reversed', count: 1 },
        ],
        timeSeries: [
          {
            _id: '2026-07-18',
            count: 4,
            totalPayout: 30,
            totalSaleAmount: 300,
          },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('7d');
    const pipeline = conversionModel.aggregate.mock.calls[0][0];

    expect(pipeline[0].$match).not.toHaveProperty('currency');
    expect(result.kpis.current).toMatchObject({
      conversionCount: 4,
      conversionTotalPayout: 30,
      conversionTotalSaleAmount: 300,
    });
    expect(result.conversionsByStatus).toEqual({
      approved: 2,
      pending: 1,
      reversed: 1,
    });
    expect(result.statistics.day.series[1].data).toEqual([4]);
    expect(result.statistics.day.series[2].data).toEqual([300]);
    const amountExpression = JSON.stringify(
      pipeline[2].$facet.currentTotals[1].$group.totalPayout,
    );
    expect(amountExpression).toContain('THB');
    expect(amountExpression).not.toContain('reversed');
  });

  it('namespaces top offers by network and provider account without a global facet sort', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        topOffers: [
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 7,
            },
            latest: { offerName: 'Involve Seven', merchantId: 17 },
            conversions: 3,
            gmv: 100,
            payout: 10,
          },
          {
            _id: {
              networkId: 'optimise',
              providerAccount: 'publisher-th',
              offerId: 7,
            },
            latest: { offerName: 'Optimise Seven', merchantId: 27 },
            conversions: 2,
            gmv: 200,
            payout: 20,
          },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('all');
    const topOfferStages =
      conversionModel.aggregate.mock.calls[0][0][2].$facet.topOffers;

    expect(topOfferStages[1]).toHaveProperty('$group');
    expect(topOfferStages[1].$group.latest).toHaveProperty('$top');
    expect(topOfferStages.slice(0, 2)).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ $sort: expect.anything() }),
      ]),
    );
    expect(result.topOffers).toEqual([
      expect.objectContaining({
        networkId: 'involve',
        providerAccount: 'default',
        offerId: 7,
        offerName: 'Involve Seven',
      }),
      expect.objectContaining({
        networkId: 'optimise',
        providerAccount: 'publisher-th',
        offerId: 7,
        offerName: 'Optimise Seven',
      }),
    ]);
  });

  it('top offers > given brands with and without a usable logo > then each row carries the logo link or null', async () => {
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        topOffers: [
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 1,
            },
            latest: { offerName: 'Square Logo', merchantId: 11 },
            conversions: 5,
            gmv: 500,
            payout: 50,
            offer: [
              {
                logo_desktop: 'https://media.gogocash.co/brands/square.webp',
                logo: 'https://img.involve.asia/legacy.png',
              },
            ],
          },
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 2,
            },
            latest: { offerName: 'Legacy Logo', merchantId: 12 },
            conversions: 4,
            gmv: 400,
            payout: 40,
            offer: [{ logo: 'https://img.involve.asia/legacy-only.png' }],
          },
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 3,
            },
            latest: { offerName: 'Banner Only', merchantId: 13 },
            conversions: 3,
            gmv: 300,
            payout: 30,
            // A logo field holding the banner is cover art, not a logo.
            offer: [
              {
                logo_desktop: 'https://media.gogocash.co/brands/cover.webp',
                banner: 'https://media.gogocash.co/brands/cover.webp?v=2',
              },
            ],
          },
          {
            _id: { networkId: 'optimise', providerAccount: 'pub', offerId: 4 },
            latest: { offerName: 'Not In Catalogue', merchantId: 14 },
            conversions: 2,
            gmv: 200,
            payout: 20,
            offer: [],
          },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);

    const result = await service.getInsights('30d');

    expect(
      result.topOffers.map(({ offerName, logoUrl }) => ({
        offerName,
        logoUrl,
      })),
    ).toEqual([
      {
        offerName: 'Square Logo',
        logoUrl: 'https://media.gogocash.co/brands/square.webp',
      },
      {
        offerName: 'Legacy Logo',
        logoUrl: 'https://img.involve.asia/legacy-only.png',
      },
      { offerName: 'Banner Only', logoUrl: null },
      { offerName: 'Not In Catalogue', logoUrl: null },
    ]);
  });

  it('top offers > joins the logo after the top eight are picked, on the catalogue identity a conversion resolves to', async () => {
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);

    await service.getInsights('30d');

    const pipeline = conversionModel.aggregate.mock.calls[0][0];
    // The manual catalogue identity rides through the projection so the join
    // can prefer it, as every other conversion-to-offer join does.
    expect(pipeline[1].$project).toMatchObject({
      catalog_offer_id: 1,
      catalog_offer_source: 1,
    });
    const stages = pipeline[2].$facet.topOffers;
    const limitAt = stages.findIndex(
      (stage: Record<string, unknown>) => '$limit' in stage,
    );
    const lookupAt = stages.findIndex(
      (stage: Record<string, unknown>) => '$lookup' in stage,
    );
    expect(stages[limitAt]).toEqual({ $limit: 8 });
    expect(lookupAt).toBeGreaterThan(limitAt);
    expect(stages[1].$group.latest.$top.output).toMatchObject({
      catalogOfferId: '$catalog_offer_id',
      catalogOfferSource: '$catalog_offer_source',
    });
    const lookup = stages[lookupAt].$lookup;
    expect(lookup.from).toBe('offers');
    expect(lookup.let).toEqual({
      oid: { $ifNull: ['$latest.catalogOfferId', '$_id.offerId'] },
      src: { $ifNull: ['$latest.catalogOfferSource', '$_id.networkId'] },
    });
    expect(lookup.pipeline).toEqual(
      expect.arrayContaining([
        {
          $match: {
            $expr: {
              $and: [
                { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                { $eq: ['$offer_id', '$$oid'] },
              ],
            },
          },
        },
        { $limit: 1 },
      ]),
    );
    // Only the fields resolvePublicOfferLogo reads leave the offers collection.
    const projection = lookup.pipeline.find(
      (stage: Record<string, unknown>) => '$project' in stage,
    ).$project;
    expect(Object.keys(projection).sort()).toEqual(
      [
        '_id',
        'banner',
        'banner_mobile',
        'logo',
        'logo_circle',
        'logo_desktop',
        'logo_mobile',
      ].sort(),
    );
  });

  it('new members > given a 7d range > then also counts the members who joined on the same dates a week before, up to the same minute', async () => {
    userModel.countDocuments.mockImplementation(
      (filter: { createdAt?: { $gte?: Date } }) =>
        Promise.resolve(
          filter.createdAt?.$gte?.toISOString() === '2026-07-04T17:00:00.000Z'
            ? 31
            : 0,
        ),
    );
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);

    const result = await service.getInsights('7d');

    // #5540: 00:00 on 05/07 in Bangkok to 19:00 on 11/07.
    expect(userModel.countDocuments).toHaveBeenCalledWith({
      createdAt: {
        $gte: new Date('2026-07-04T17:00:00.000Z'),
        $lte: new Date('2026-07-11T12:00:00.000Z'),
      },
    });
    expect(result.kpis.priorNewUsersInPeriod).toBe(31);
  });

  it('new members > given a country admin > then the prior-period count is held to their markets', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);

    await service.getInsights('30d', {
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    });

    expect(userModel.countDocuments).toHaveBeenCalledWith({
      createdAt: {
        $gte: new Date('2026-05-19T17:00:00.000Z'),
        $lte: new Date('2026-06-18T12:00:00.000Z'),
      },
      market: { $in: ['VN'] },
    });
  });

  it('new members > given the All range > then there is no prior-period count', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);

    const result = await service.getInsights('all');

    expect(result.kpis).toHaveProperty('priorNewUsersInPeriod', null);
  });

  it('excludes both flagged and legacy-signature quest rewards and reports unknown statuses', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        byStatus: [
          { _id: 'approved', count: 1 },
          { _id: 'provider_mystery', count: 2 },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      { _id: 'pending', count: 1, totalAmount: 25 },
      { _id: 'provider_mystery', count: 3, totalAmount: 500 },
    ]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('30d');
    const scope = conversionModel.aggregate.mock.calls[0][0][0].$match;

    expect(scope).toMatchObject({
      quest_synthetic_reward: { $ne: true },
      offer_name: { $ne: 'reward_conversion_quest' },
    });
    expect(result.withdrawByStatus.pending).toMatchObject({
      count: 1,
      total: 25,
    });
    expect(result.alerts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'conversion-status-unknown',
          body: expect.stringContaining('2'),
        }),
        expect.objectContaining({
          id: 'withdraw-status-unknown',
          body: expect.stringContaining('3'),
        }),
      ]),
    );
    /*
     * #1835 — the negative, and it doubles as the rolling-deploy case. This
     * fixture's offer health row carries no `missingMerchantDomains` at all,
     * exactly like an API pod that has not yet been redeployed. The count maps
     * to 0 and the alert must stay away rather than firing "0 of 0".
     */
    expect(
      result.alerts.some(
        (alert) => alert.id === 'catalog-merchant-authority-gap',
      ),
    ).toBe(false);
  });

  // `quarantined` is app-owned, written by the postback attribution guard for a
  // conversion whose aff_sub matches no mint we issued. It is an EXPECTED
  // condition with a non-trivial population, so counting it as an unrecognised
  // vendor status would fire this high-severity alert permanently and
  // desensitise ops to genuine feed corruption — which is what the alert is for.
  it('does not raise the unknown-status alert for app-owned quarantined conversions', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        byStatus: [
          { _id: 'approved', count: 1 },
          { _id: 'quarantined', count: 7 },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      { _id: 'pending', count: 1, totalAmount: 25 },
    ]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('30d');

    expect(result.alerts).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'conversion-status-unknown' }),
      ]),
    );
  });

  // #5456 (founder, 4 Nov 2026: option A): Involve stores a travel booking
  // whose stay has not happened yet as `yet to consume`. It is a normal open
  // status, counted with pending, never an unrecognised one.
  it('counts yet to consume with pending and raises no unknown-status alert for it', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        currentTotals: [{ count: 10 }],
        byStatus: [
          { _id: 'approved', count: 5 },
          { _id: 'pending', count: 1 },
          { _id: 'yet to consume', count: 4 },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      { _id: 'pending', count: 1, totalAmount: 25 },
    ]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('30d');

    expect(result.alerts).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'conversion-status-unknown' }),
      ]),
    );
    // 1 pending + 4 waiting for the stay, of 10.
    expect(result.conversionHealth.pendingRatePct).toBe(50);
  });

  it('includes yet to consume money wherever pending money is counted', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      { byStatus: [{ _id: 'approved', count: 1 }] },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      { _id: 'pending', count: 1, totalAmount: 25 },
    ]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    await service.getInsights('30d');

    const pipelines = JSON.stringify(conversionModel.aggregate.mock.calls);
    expect(pipelines).toContain(
      '["approved","pending","paid","yet to consume"]',
    );
    expect(pipelines).not.toContain('["approved","pending","paid"]');
  });

  it('still raises the unknown-status alert for a genuinely unrecognised vendor status', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        byStatus: [
          { _id: 'quarantined', count: 7 },
          { _id: 'provider_mystery', count: 2 },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      { _id: 'pending', count: 1, totalAmount: 25 },
    ]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('30d');

    // Only the 2 mystery rows count — the 7 quarantined ones must not inflate it.
    expect(result.alerts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'conversion-status-unknown',
          body: expect.stringContaining('2'),
        }),
      ]),
    );
  });

  it('counts dashboard user headline totals separately from timestamp-scoped growth', async () => {
    userModel.countDocuments
      .mockResolvedValueOnce(790)
      .mockResolvedValueOnce(714)
      .mockResolvedValueOnce(48)
      .mockResolvedValueOnce(27)
      .mockResolvedValueOnce(1);
    myCashbackModel.countDocuments
      .mockResolvedValueOnce(1410613)
      .mockResolvedValueOnce(1410000)
      .mockResolvedValueOnce(613);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('7d');

    expect(userModel.countDocuments).toHaveBeenNthCalledWith(1, {});
    // #5540: members as of 19:00 on 11/07, the same minute a week before.
    expect(userModel.countDocuments).toHaveBeenNthCalledWith(2, {
      createdAt: { $lte: new Date('2026-07-11T12:00:00.000Z') },
    });
    expect(userModel.countDocuments).toHaveBeenNthCalledWith(3, {
      createdAt: {
        $gte: new Date('2026-07-11T17:00:00.000Z'),
        $lte: new Date('2026-07-18T12:00:00.000Z'),
      },
    });
    expect(userModel.countDocuments).toHaveBeenNthCalledWith(4, {
      $or: [{ createdAt: { $exists: false } }, { createdAt: null }],
    });
    expect(userModel.countDocuments).toHaveBeenNthCalledWith(5, {
      createdAt: { $gt: new Date('2026-07-18T12:00:00.000Z') },
    });
    expect(myCashbackModel.countDocuments).toHaveBeenNthCalledWith(1, {});
    expect(myCashbackModel.countDocuments).toHaveBeenNthCalledWith(2, {
      createdAt: { $lte: new Date('2026-07-11T12:00:00.000Z') },
    });
    expect(myCashbackModel.countDocuments).toHaveBeenNthCalledWith(3, {
      createdAt: {
        $gte: new Date('2026-07-11T17:00:00.000Z'),
        $lte: new Date('2026-07-18T12:00:00.000Z'),
      },
    });
    expect(result.kpis.current).toMatchObject({
      gogocashUsers: 790,
      mycashbackUsers: 1410613,
    });
    expect(result.kpis.prior).toMatchObject({
      gogocashUsers: 714,
      mycashbackUsers: 1410000,
    });
    expect(result.kpis.newUsersInPeriod).toBe(48);
    expect(result.growth?.newGoGoCashUsers).toBe(48);
    expect(result.growth?.newMyCashbackReach).toBe(613);
    expect(result.dataQuality.notices).toEqual(
      expect.arrayContaining([
        expect.stringContaining('27 GoGoCash user(s) are missing createdAt'),
      ]),
    );
  });

  it('insights > given 30d at 00:01 in Bangkok > then every read takes the 30 whole Bangkok days up to now, and the period before the same dates a period earlier up to 00:01 (#5540)', async () => {
    // 00:01 on 15/10/2026 in Bangkok; UTC still reads 14/10.
    jest.setSystemTime(new Date('2026-10-14T17:01:00.000Z'));
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('30d');

    const window = {
      $gte: new Date('2026-09-15T17:00:00.000Z'),
      $lte: new Date('2026-10-14T17:01:00.000Z'),
    };
    const before = {
      $gte: new Date('2026-08-16T17:00:00.000Z'),
      $lte: new Date('2026-09-14T17:01:00.000Z'),
    };
    // 16/09 to 15/10: 30 Bangkok dates, never 15/09.
    expect(result.period).toEqual({
      from: '2026-09-15T17:00:00.000Z',
      to: '2026-10-14T17:01:00.000Z',
    });
    const conversions = conversionModel.aggregate.mock.calls[0][0];
    expect(conversions[0].$match.datetime_conversion).toEqual({
      $gte: before.$gte,
      $lte: window.$lte,
    });
    expect(conversions[2].$facet.currentTotals[0]).toEqual({
      $match: { datetime_conversion: window },
    });
    expect(conversions[2].$facet.priorTotals[0]).toEqual({
      $match: { datetime_conversion: before },
    });
    expect(userModel.countDocuments).toHaveBeenCalledWith({
      createdAt: window,
    });
    expect(userModel.countDocuments).toHaveBeenCalledWith({
      createdAt: before,
    });
    expect(userModel.countDocuments).toHaveBeenCalledWith({
      createdAt: { $lte: before.$lte },
    });
    expect(myCashbackModel.countDocuments).toHaveBeenCalledWith({
      createdAt: window,
    });
    expect(
      deeplinkModel.aggregate.mock.calls[0][0][0].$match.click_date.$elemMatch,
    ).toEqual(window);
    expect(favoriteOfferModel.aggregate.mock.calls[0][0][0]).toEqual({
      $match: { createdAt: window },
    });
    expect(pointModel.aggregate.mock.calls[0][0][0]).toEqual({
      $match: { createdAt: window },
    });
  });

  it('interprets custom dates as exact Asia/Bangkok calendar-day instants', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('custom:2026-07-01:2026-07-18');
    const pipeline = conversionModel.aggregate.mock.calls[0][0];

    expect(result.period).toEqual({
      from: '2026-06-30T17:00:00.000Z',
      to: '2026-07-18T16:59:59.999Z',
    });
    expect(pipeline[0].$match.datetime_conversion).toEqual({
      $gte: new Date('2026-06-12T17:00:00.000Z'),
      $lte: new Date('2026-07-18T16:59:59.999Z'),
    });
    expect(userModel.countDocuments).toHaveBeenNthCalledWith(2, {
      createdAt: { $lte: new Date('2026-06-30T16:59:59.999Z') },
    });
  });

  it('builds distinct day, week, month, quarter, and year buckets from daily rows', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([
      {
        timeSeries: [
          {
            _id: '2025-12-31',
            count: 1,
            totalPayout: 10,
            totalSaleAmount: 100,
          },
          {
            _id: '2026-01-01',
            count: 2,
            totalPayout: 20,
            totalSaleAmount: 200,
          },
          {
            _id: '2026-01-05',
            count: 3,
            totalPayout: 30,
            totalSaleAmount: 300,
          },
          {
            _id: '2026-04-01',
            count: 4,
            totalPayout: 40,
            totalSaleAmount: 400,
          },
          {
            _id: '2027-01-01',
            count: 5,
            totalPayout: 50,
            totalSaleAmount: 500,
          },
        ],
      },
    ]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const { statistics } = await service.getInsights('all');

    expect(statistics.day.categories).toEqual([
      '2025-12-31',
      '2026-01-01',
      '2026-01-05',
      '2026-04-01',
      '2027-01-01',
    ]);
    expect(statistics.week.categories).toEqual([
      '2025-12-29',
      '2026-01-05',
      '2026-03-30',
      '2026-12-28',
    ]);
    expect(statistics.week.series[1].data).toEqual([3, 3, 4, 5]);
    expect(statistics.month.categories).toEqual([
      '2025-12',
      '2026-01',
      '2026-04',
      '2027-01',
    ]);
    expect(statistics.quarter.categories).toEqual([
      '2025-Q4',
      '2026-Q1',
      '2026-Q2',
      '2027-Q1',
    ]);
    expect(statistics.year.categories).toEqual(['2025', '2026', '2027']);
    expect(statistics.year.series[2].data).toEqual([100, 900, 500]);
  });

  /*
   * #3106: every money figure on the dashboard is cut to 2 decimals, never
   * rounded, and a total is the sum of lines that were already cut.
   */
  describe('money is cut, never rounded (#3106)', () => {
    it('summary > given figures past 2 decimals > then each is cut and the bucket adds cut lines', async () => {
      conversionModel.aggregate.mockResolvedValueOnce([
        { count: 3, totalPayout: 24.958, totalSaleAmount: 0.1 + 0.2 },
      ]);
      withdrawModel.aggregate.mockResolvedValueOnce([
        { _id: 'pending', count: 1, totalAmount: 10.559 },
        { _id: 'completed', count: 1, totalAmount: 97.87000000000012 },
        { _id: 'approved', count: 1, totalAmount: 0.999 },
      ]);

      const summary = await service.getSummary();

      expect(summary).toMatchObject({
        conversionTotalPayout: 24.95,
        conversionTotalSaleAmount: 0.3,
        withdrawByStatus: {
          pending: { total: 10.55 },
          // 97.87 + 0.99, never a rounding of 98.869.
          approved: { total: 98.86 },
        },
      });
    });

    it('insights > given figures past 2 decimals > then tiles, breakdowns and chart buckets are cut', async () => {
      userModel.countDocuments.mockResolvedValue(0);
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValueOnce([
        {
          currentTotals: [
            { count: 2, totalPayout: 24.958, totalSaleAmount: 0.999 },
          ],
          currencyBreakdown: [
            { _id: 'THB', conversions: 2, gmv: 24.958, payout: 0.999 },
          ],
          topOffers: [
            {
              _id: { offerId: 101 },
              latest: { offerName: 'Shop' },
              conversions: 2,
              gmv: 24.958,
              payout: 0.999,
            },
          ],
          networkBreakdown: [
            {
              _id: 'involve',
              offerIds: [101],
              conversions: 2,
              gmv: 24.958,
              payout: 0.999,
            },
          ],
          timeSeries: [
            {
              _id: '2026-01-01',
              count: 1,
              totalPayout: 24.958,
              totalSaleAmount: 0.999,
            },
            {
              _id: '2026-01-02',
              count: 1,
              totalPayout: 0.999,
              totalSaleAmount: 0.999,
            },
          ],
        },
      ]);
      withdrawModel.aggregate.mockResolvedValueOnce([
        { _id: 'pending', count: 1, totalAmount: 10.559, netAmount: 9.991 },
        {
          _id: 'completed',
          count: 1,
          totalAmount: 0.999,
          netAmount: 0.999,
          feeAmount: 0.009,
        },
        {
          _id: 'paid',
          count: 1,
          totalAmount: 97.87000000000012,
          netAmount: 0.1 + 0.2,
          feeAmount: 0.999,
        },
      ]);
      withdrawModel.countDocuments.mockResolvedValueOnce(0);

      const result = await service.getInsights('all');

      expect(result.kpis.current).toMatchObject({
        conversionTotalPayout: 24.95,
        conversionTotalSaleAmount: 0.99,
      });
      expect(result.currencyBreakdown[0]).toMatchObject({
        gmv: 24.95,
        payout: 0.99,
      });
      expect(result.topOffers[0]).toMatchObject({ gmv: 24.95, payout: 0.99 });
      expect(result.networkBreakdown[0]).toMatchObject({
        gmv: 24.95,
        payout: 0.99,
      });
      expect(result.withdrawQueue).toMatchObject({
        pendingGross: 10.55,
        pendingNet: 9.99,
        approvedGross: 98.86,
        approvedNet: 1.29,
        feesCollected: 0.99,
      });
      // The year adds the cut days: 0.99 + 0.99 and 24.95 + 0.99.
      expect(result.statistics.year.series[2].data).toEqual([1.98]);
      expect(result.statistics.year.series[3].data).toEqual([25.94]);
    });

    it('pipelines > given rows past 2 decimals > then MongoDB adds each row cut, never a raw float', async () => {
      userModel.countDocuments.mockResolvedValue(0);
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValueOnce([{}]);
      withdrawModel.aggregate.mockResolvedValueOnce([]);
      withdrawModel.countDocuments.mockResolvedValueOnce(0);

      await service.getInsights('30d');

      const facet = conversionModel.aggregate.mock.calls[0][0][2].$facet;
      const conversions = [
        { currency: 'THB', conversion_status: 'approved', payout: 24.958 },
        { currency: ' thb ', conversion_status: 'pending', payout: 0.999 },
        // #5456: a travel booking before its stay is open money, like pending.
        {
          currency: 'THB',
          conversion_status: ' Yet To Consume ',
          payout: 3.336,
        },
        // Not money on the dashboard: wrong status, wrong currency.
        { currency: 'THB', conversion_status: 'reversed', payout: 5 },
        { currency: 'USD', conversion_status: 'approved', payout: 7 },
      ];
      expect(
        sumAccumulator(facet.currentTotals[1].$group.totalPayout, conversions),
      ).toBeCloseTo(29.27, 9);

      const withdrawals = [
        { amount_total: 10.559, amount_net: 9.991 },
        { amount_total: 0.999, amount_net: 0.999 },
      ];
      const group = withdrawModel.aggregate.mock.calls[0][0][1].$group;
      expect(sumAccumulator(group.totalAmount, withdrawals)).toBeCloseTo(
        11.54,
        9,
      );
      expect(sumAccumulator(group.netAmount, withdrawals)).toBeCloseTo(
        10.98,
        9,
      );
      // The fee is the cut total less the cut net: 10.55 - 9.99.
      expect(sumAccumulator(group.feeAmount, withdrawals)).toBeCloseTo(0.56, 9);
    });
  });

  /*
   * #3679 (D22, decided 25 Oct 2026): money per currency, in that currency.
   * Amounts in different currencies are never added together; the THB
   * fields stay for the pages that still read them.
   */
  describe('money per currency, in that currency (#3679)', () => {
    const offerKey = (offerId: number, currency?: string) => ({
      networkId: 'involve',
      providerAccount: 'default',
      offerId,
      ...(currency ? { currency } : {}),
    });

    function primeInsights(facets: Record<string, unknown>) {
      userModel.countDocuments.mockResolvedValue(0);
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValueOnce([facets]);
      withdrawModel.aggregate.mockResolvedValueOnce([]);
      withdrawModel.countDocuments.mockResolvedValueOnce(0);
    }

    it('insights > given THB and MYR conversions > then Top brands, By partner and the period before carry one money line per currency', async () => {
      primeInsights({
        currentTotals: [{ count: 5, totalPayout: 30, totalSaleAmount: 300 }],
        priorTotals: [{ count: 2, totalPayout: 10, totalSaleAmount: 100 }],
        currencyBreakdown: [
          { _id: 'THB', conversions: 3, gmv: 300, payout: 30 },
          { _id: 'MYR', conversions: 2, gmv: 50.559, payout: 5.999 },
        ],
        priorCurrencyBreakdown: [
          { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
          { _id: 'MYR', conversions: 1, gmv: 20, payout: 2 },
        ],
        topOffers: [
          {
            _id: offerKey(101),
            latest: { offerName: 'Shop' },
            conversions: 5,
            gmv: 300,
            payout: 30,
          },
        ],
        topOfferCurrencies: [
          {
            _id: offerKey(101, 'MYR'),
            conversions: 2,
            gmv: 50.559,
            payout: 5.999,
          },
          { _id: offerKey(101, 'THB'), conversions: 3, gmv: 300, payout: 30 },
          { _id: offerKey(202, 'THB'), conversions: 9, gmv: 1, payout: 1 },
        ],
        networkBreakdown: [
          {
            _id: 'involve',
            offerIds: [101, 202],
            conversions: 5,
            gmv: 300,
            payout: 30,
          },
        ],
        networkCurrencies: [
          {
            _id: { networkId: 'involve', currency: 'MYR' },
            conversions: 2,
            gmv: 50.559,
            payout: 5.999,
          },
          {
            _id: { networkId: 'involve', currency: 'THB' },
            conversions: 3,
            gmv: 300,
            payout: 30,
          },
        ],
      });

      const result = await service.getInsights('30d');

      const thb = { currency: 'THB', conversions: 3, gmv: 300, payout: 30 };
      const myr = { currency: 'MYR', conversions: 2, gmv: 50.55, payout: 5.99 };
      expect(result.priorCurrencyBreakdown).toEqual([
        { currency: 'THB', conversions: 1, gmv: 100, payout: 10 },
        { currency: 'MYR', conversions: 1, gmv: 20, payout: 2 },
      ]);
      // Offer 202's THB line belongs to offer 202, not to offer 101.
      expect(result.topOffers[0].moneyByCurrency).toEqual([thb, myr]);
      expect(result.networkBreakdown[0].moneyByCurrency).toEqual([thb, myr]);
      expect(result.topOffers[0]).toMatchObject({
        gmv: 300,
        payout: 30,
        currency: 'THB',
      });
      expect(result.currencyBreakdown).toEqual([thb, myr]);
    });

    it('insights > given a Top brands row with no per-currency lines > then its moneyByCurrency is an empty list', async () => {
      primeInsights({
        topOffers: [
          {
            _id: offerKey(303),
            latest: { offerName: 'Shop' },
            conversions: 1,
            gmv: 1,
            payout: 1,
          },
        ],
      });

      const result = await service.getInsights('30d');

      expect(result.topOffers[0].moneyByCurrency).toEqual([]);
    });

    it('insights > given the All range > then there is no period before, so priorCurrencyBreakdown is null and its facet matches nothing', async () => {
      primeInsights({});

      const result = await service.getInsights('all');

      expect(result.priorCurrencyBreakdown).toBeNull();
      const facet = conversionModel.aggregate.mock.calls[0][0][2].$facet;
      expect(facet.priorCurrencyBreakdown).toEqual([
        { $match: { $expr: { $eq: [1, 0] } } },
      ]);
    });

    it('pipelines > each per-currency facet groups by the Top brands or By partner identity plus the currency, so currencies are never added together', async () => {
      primeInsights({});

      await service.getInsights('30d');

      const facet = conversionModel.aggregate.mock.calls[0][0][2].$facet;
      expect(facet).toHaveProperty('topOfferCurrencies');
      expect(facet).toHaveProperty('networkCurrencies');
      expect(facet).toHaveProperty('priorCurrencyBreakdown');
      const currencyKey = facet.currencyBreakdown[1].$group._id;
      expect(facet.topOfferCurrencies[0]).toEqual(facet.topOffers[0]);
      expect(facet.topOfferCurrencies[1].$group._id).toEqual({
        ...facet.topOffers[1].$group._id,
        currency: currencyKey,
      });
      expect(facet.networkCurrencies[1].$group._id).toEqual({
        networkId: facet.networkBreakdown[1].$group._id,
        currency: currencyKey,
      });
      expect(facet.priorCurrencyBreakdown[0]).toEqual(facet.priorTotals[0]);
      expect(facet.priorCurrencyBreakdown[1].$group._id).toEqual(currencyKey);
      // One currency's rows: eligible statuses only, each cut before the sum.
      const myr = [
        {
          currency: 'MYR',
          conversion_status: 'approved',
          sale_amount: 10.559,
          payout: 1.009,
        },
        {
          currency: ' myr ',
          conversion_status: 'pending',
          sale_amount: 0.999,
          payout: 0.999,
        },
        {
          currency: 'MYR',
          conversion_status: 'reversed',
          sale_amount: 5,
          payout: 5,
        },
      ];
      for (const group of [
        facet.topOfferCurrencies[1].$group,
        facet.networkCurrencies[1].$group,
        facet.priorCurrencyBreakdown[1].$group,
      ]) {
        expect(sumAccumulator(group.gmv, myr)).toBeCloseTo(11.54, 9);
        expect(sumAccumulator(group.payout, myr)).toBeCloseTo(1.99, 9);
        expect(sumAccumulator(group.conversions, myr)).toBe(3);
      }
    });
  });

  /*
   * BE-27 (#4366, founder decision 1 Nov 2026: gross share). GoGoCash's share
   * of partner commission, per currency: for the orders the commission
   * (`payout`) counts, the commission minus the cashback members get for
   * those orders, as their wallets show it. So commission = member cashback
   * + GoGoCash's share, to the satang. Never added across currencies.
   *
   * Review round 1 (L1): the share is its own read, sent after the main
   * conversion read and bounded by `maxTimeMS`, so it can never fail or hold
   * up the rest of the dashboard.
   *
   * Review round 2 (L1): the share is read only when the request asks for it
   * (`include=share`, the Executive overview). Without it the read is
   * `main`'s: no Fee Structure read and no share read.
   */
  describe("GoGoCash's share of partner commission (#4366)", () => {
    const feeRateModel = { findOne: jest.fn() };
    /** What the controller passes for `include=share`. */
    const SHARE = { share: true } as const;
    /** A purchase time after the Max cap cutoff, for the wallet's `$$NOW`. */
    const PRICED_AT = new Date('2026-10-01T00:00:00.000Z');
    /** A member: the wallet reads orders by an ObjectId `user_id`. */
    const MEMBER = new Types.ObjectId('665f0c0ffee0000000000001');
    /** The share read's bound (`SHARE_READ_MAX_TIME_MS`). */
    const SHARE_BOUND = { maxTimeMS: 3_000 };
    let shareService: DashboardService;
    let warn: jest.SpyInstance;

    function feeReads(read: () => Promise<unknown>) {
      feeRateModel.findOne.mockReturnValue({
        lean: () => ({ exec: read }),
      });
    }

    function serviceWithFee(model: unknown = feeRateModel) {
      return new DashboardService(
        new MongoDashboardMembersAdapter(
          userModel as never,
          myCashbackModel as never,
          deeplinkModel as never,
          conversionModel as never,
          pointModel as never,
          withdrawModel as never,
        ),
        new MongoDashboardMoneyAdapter(
          conversionModel as never,
          withdrawModel as never,
          model as never,
        ),
        new MongoDashboardEngagementAdapter(
          questModel as never,
          deeplinkModel as never,
          offerModel as never,
          favoriteOfferModel as never,
          pointModel as never,
        ),
        cacheManager as never,
      );
    }

    /** The share read's rows for one window's `{ _id: code, ... }` rows. */
    function shareAnswer(
      current: unknown[] = [],
      prior: unknown[] = [],
    ): Record<string, unknown>[] {
      const tagged = (period: string, rows: unknown[]) =>
        rows.map((raw) => {
          const { _id, ...sums } = raw as Record<string, unknown>;
          return { _id: { period, currency: _id }, ...sums };
        });
      return [...tagged('current', current), ...tagged('prior', prior)];
    }

    /**
     * The main read answers `facets` without the share keys; when the share
     * read is expected (`shareRead`), it answers the share keys' rows.
     */
    function primeInsights(
      facets: Record<string, unknown>,
      shareRead: 'answers' | 'not sent' = 'answers',
    ) {
      const { currencyShare, priorCurrencyShare, ...main } = facets;
      userModel.countDocuments.mockResolvedValue(0);
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValueOnce([main]);
      if (shareRead === 'answers') {
        conversionModel.aggregate.mockResolvedValueOnce(
          shareAnswer(
            currencyShare as unknown[] | undefined,
            priorCurrencyShare as unknown[] | undefined,
          ),
        );
      }
      withdrawModel.aggregate.mockResolvedValueOnce([]);
      withdrawModel.countDocuments.mockResolvedValueOnce(0);
    }

    function mainPipeline() {
      return conversionModel.aggregate.mock.calls[0][0];
    }

    function mainFacet() {
      return mainPipeline()[2].$facet;
    }

    /** The share read: the second conversion read sent. */
    function sharePipeline(): Record<string, unknown>[] {
      expect(conversionModel.aggregate).toHaveBeenCalledTimes(2);
      return conversionModel.aggregate.mock.calls[1][0];
    }

    /** The one `$group` stage of a facet's stages. */
    function groupOf(stages: Record<string, unknown>[]) {
      const groups = stages.filter((stage) => '$group' in stage);
      expect(groups).toHaveLength(1);
      return groups[0].$group as Record<string, unknown>;
    }

    /** True when a `$match` `$expr` keeps the row (the evaluator runs it). */
    function keeps(expr: unknown, row: Record<string, unknown>): boolean {
      return sumAccumulator({ $sum: { $cond: [expr, 1, 0] } }, [row]) === 1;
    }

    /** Which window a `$group` period key puts one row in (the evaluator runs it). */
    function keyOf(expr: unknown, row: Record<string, unknown>) {
      return ['current', 'prior'].find((window) =>
        keeps({ $eq: [expr, window] }, row),
      );
    }

    /** Every `$field` path an expression reads; `$$` variables are not fields. */
    function fieldPaths(value: unknown, into: string[] = []): string[] {
      if (typeof value === 'string') {
        if (value.startsWith('$') && !value.startsWith('$$')) {
          into.push(value.slice(1));
        }
      } else if (Array.isArray(value)) {
        for (const item of value) fieldPaths(item, into);
      } else if (
        value &&
        typeof value === 'object' &&
        !(value instanceof Date)
      ) {
        for (const item of Object.values(value)) fieldPaths(item, into);
      }
      return into;
    }

    beforeEach(() => {
      feeReads(() => Promise.resolve({ ...PAYOUT_PARITY_FEE }));
      shareService = serviceWithFee();
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      warn.mockRestore();
      // A queued answer a test did not use must not reach the next test.
      conversionModel.aggregate.mockReset();
    });

    it('insights > given orders in THB and USD > then each line carries the member cashback and the share, and commission = cashback + share to the satang', async () => {
      primeInsights({
        currencyBreakdown: [
          { _id: 'THB', conversions: 3, gmv: 300, payout: 30.999 },
          { _id: 'USD', conversions: 2, gmv: 50, payout: 2.03 },
          // Only a rejected order: no commission, so no share row either.
          { _id: 'MYR', conversions: 1, gmv: 0, payout: 0 },
        ],
        currencyShare: [
          { _id: 'THB', commission: 3099, memberCashback: 2169 },
          { _id: 'USD', commission: 203, memberCashback: 142 },
        ],
        priorCurrencyBreakdown: [
          { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
        ],
        priorCurrencyShare: [
          { _id: 'THB', commission: 1000, memberCashback: 700 },
        ],
      });

      const result = await shareService.getInsights(
        '30d',
        HQ,
        undefined,
        SHARE,
      );

      expect(result.currencyBreakdown).toEqual([
        {
          currency: 'THB',
          conversions: 3,
          gmv: 300,
          payout: 30.99,
          memberCashback: 21.69,
          gogocashShare: 9.3,
        },
        {
          currency: 'USD',
          conversions: 2,
          gmv: 50,
          payout: 2.03,
          memberCashback: 1.42,
          gogocashShare: 0.61,
        },
        {
          currency: 'MYR',
          conversions: 1,
          gmv: 0,
          payout: 0,
          memberCashback: 0,
          gogocashShare: 0,
        },
      ]);
      expect(result.priorCurrencyBreakdown).toEqual([
        {
          currency: 'THB',
          conversions: 1,
          gmv: 100,
          payout: 10,
          memberCashback: 7,
          gogocashShare: 3,
        },
      ]);
      for (const line of [
        ...result.currencyBreakdown,
        ...(result.priorCurrencyBreakdown ?? []),
      ]) {
        expect([line.currency, cutMoneyToMinor(line.payout)]).toEqual([
          line.currency,
          cutMoneyToMinor(line.memberCashback!) +
            cutMoneyToMinor(line.gogocashShare!),
        ]);
      }
      // The THB-only figures and the Top brands rows stay as they were.
      expect(result.currency).toBe('THB');
      expect(result.topOffers).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ['no options', [] as unknown[]],
      ['share: false', [HQ, undefined, { share: false }]],
    ])(
      'reads > given a request without include=share (%s, page 7) > then no Fee Structure read and no share read are sent: every read is the one a service without the share sends, and no line carries the share',
      async (_label, args) => {
        const facets = {
          currentTotals: [{ count: 2, totalPayout: 10, totalSaleAmount: 100 }],
          currencyBreakdown: [
            { _id: 'THB', conversions: 2, gmv: 100, payout: 10 },
          ],
          priorCurrencyBreakdown: [
            { _id: 'THB', conversions: 1, gmv: 50, payout: 5 },
          ],
        };
        const models = {
          userModel,
          myCashbackModel,
          conversionModel,
          withdrawModel,
          questModel,
          deeplinkModel,
          offerModel,
          favoriteOfferModel,
          pointModel,
          cacheManager,
        };
        /** Every read each model was sent, with its arguments, in order. */
        const sent = () =>
          JSON.stringify(
            Object.entries(models).map(([name, model]) => [
              name,
              Object.entries(model).map(([method, mock]) => [
                method,
                (mock as jest.Mock).mock.calls,
              ]),
            ]),
          );
        // The read as `main` sends it: a service with no Fee Structure model.
        primeInsights(facets, 'not sent');
        const before = await service.getInsights('30d');
        const reads = sent();
        jest.clearAllMocks();

        primeInsights(facets, 'not sent');
        const result = await (
          shareService.getInsights as (...args: unknown[]) => Promise<unknown>
        )('30d', ...args);

        expect(feeRateModel.findOne).not.toHaveBeenCalled();
        expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
        expect(sent()).toBe(reads);
        expect(result).toEqual(before);
        const lines = result as typeof before;
        expect(lines.currencyBreakdown).toEqual([
          { currency: 'THB', conversions: 2, gmv: 100, payout: 10 },
        ]);
        expect(lines.priorCurrencyBreakdown).toEqual([
          { currency: 'THB', conversions: 1, gmv: 50, payout: 5 },
        ]);
        expect(warn).not.toHaveBeenCalled();
      },
    );

    it('reads > given include=share > then the Fee Structure read and the share read run beside the other reads: none of them waits for the fee', async () => {
      let release: (fee: unknown) => void = () => undefined;
      feeReads(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      primeInsights({
        currencyBreakdown: [
          { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
        ],
        currencyShare: [{ _id: 'THB', commission: 1000, memberCashback: 700 }],
      });

      const pending = shareService.getInsights('30d', HQ, undefined, SHARE);
      for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
      const sentBeforeTheFee = {
        fee: feeRateModel.findOne.mock.calls.length,
        conversion: conversionModel.aggregate.mock.calls.length,
        withdraw: withdrawModel.aggregate.mock.calls.length,
        users: userModel.countDocuments.mock.calls.length > 0,
      };
      // Released before any check, so a failed check cannot leave this read
      // pending with answers queued for the next test.
      release({ ...PAYOUT_PARITY_FEE });
      const result = await pending;

      // The fee was still being read, and every other read was already sent.
      expect(sentBeforeTheFee).toEqual({
        fee: 1,
        conversion: 1,
        // The status buckets and (#4965) the bank-details read.
        withdraw: 2,
        users: true,
      });

      expect(conversionModel.aggregate).toHaveBeenCalledTimes(2);
      expect(conversionModel.aggregate.mock.calls[1][1]).toEqual(SHARE_BOUND);
      expect(result.currencyBreakdown[0]).toMatchObject({
        memberCashback: 7,
        gogocashShare: 3,
      });
    });

    it('reads > the share is its own read, sent after the main conversion read and bounded by maxTimeMS; the main read carries none of it', async () => {
      primeInsights({});

      await shareService.getInsights('30d', HQ, undefined, SHARE);

      expect(conversionModel.aggregate).toHaveBeenCalledTimes(2);
      expect(conversionModel.aggregate.mock.calls[1][1]).toEqual(SHARE_BOUND);
      // The main read is today's: no bound, no wallet pricing, no offer join
      // per order, and none of the wallet's fields in its projection.
      expect(conversionModel.aggregate.mock.calls[0][1]).toBeUndefined();
      const main = JSON.stringify(mainPipeline());
      expect(main).not.toContain('payoutNew');
      expect(main).not.toContain('locked_cashback');
      expect(main).not.toContain('"currencyShare"');
      expect(Object.keys(mainFacet())).not.toContain('priorCurrencyShare');
    });

    it('insights > given the share read times out > then no line carries the share, the rest of the dashboard answers, and one warning names the timeout and nothing else', async () => {
      primeInsights(
        {
          currentTotals: [{ count: 2, totalPayout: 10, totalSaleAmount: 100 }],
          currencyBreakdown: [
            { _id: 'THB', conversions: 2, gmv: 100, payout: 10 },
          ],
          priorCurrencyBreakdown: [
            { _id: 'THB', conversions: 1, gmv: 50, payout: 5 },
          ],
        },
        'not sent',
      );
      conversionModel.aggregate.mockRejectedValueOnce(
        Object.assign(
          new Error('operation exceeded time limit on host db.internal'),
          { name: 'MongoServerError', codeName: 'MaxTimeMSExpired' },
        ),
      );

      const result = await shareService.getInsights(
        '30d',
        HQ,
        undefined,
        SHARE,
      );

      expect(result.currencyBreakdown).toEqual([
        { currency: 'THB', conversions: 2, gmv: 100, payout: 10 },
      ]);
      expect(result.priorCurrencyBreakdown).toEqual([
        { currency: 'THB', conversions: 1, gmv: 50, payout: 5 },
      ]);
      expect(result.kpis.current.conversionCount).toBe(2);
      expect(warn.mock.calls).toEqual([
        [
          "GoGoCash's share left out: the share read failed (MongoServerError MaxTimeMSExpired)",
        ],
      ]);
    });

    it.each([
      ['rows of a window it does not know', [{ _id: { period: 'next' } }]],
      ['no rows at all', null],
    ])(
      'insights > given the share read answers %s > then no line carries the share, with one warning',
      async (_label, answer) => {
        primeInsights(
          {
            currencyBreakdown: [
              { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
            ],
          },
          'not sent',
        );
        conversionModel.aggregate.mockResolvedValueOnce(answer);

        const result = await shareService.getInsights(
          '30d',
          HQ,
          undefined,
          SHARE,
        );

        expect(result.currencyBreakdown).toEqual([
          { currency: 'THB', conversions: 1, gmv: 100, payout: 10 },
        ]);
        expect(warn.mock.calls).toEqual([
          ["GoGoCash's share left out: the share read answered no rows"],
        ]);
      },
    );

    it('insights > given a locked cashback above a later, lower commission > then the share is below 0 and still adds up', async () => {
      primeInsights({
        currencyBreakdown: [
          { _id: 'THB', conversions: 1, gmv: 100, payout: 5 },
        ],
        currencyShare: [{ _id: 'THB', commission: 500, memberCashback: 700 }],
      });

      const result = await shareService.getInsights(
        '30d',
        HQ,
        undefined,
        SHARE,
      );

      expect(result.currencyBreakdown[0]).toMatchObject({
        payout: 5,
        memberCashback: 7,
        gogocashShare: -2,
      });
    });

    it('insights > given lines whose orders do not add up to their commission > then those lines leave the share out, never a wrong one, and one warning names each by code and reason only', async () => {
      primeInsights({
        currencyBreakdown: [
          { _id: 'THB', conversions: 2, gmv: 200, payout: 30 },
          { _id: 'USD', conversions: 1, gmv: 20, payout: 2 },
          { _id: 'MYR', conversions: 1, gmv: 10, payout: 1 },
          { _id: 'SGD', conversions: 1, gmv: 10, payout: 1 },
          { _id: 'VND', conversions: 1, gmv: 10, payout: 1 },
          { _id: 'PHP', conversions: 1, gmv: 10, payout: 1 },
          // Stored text that is not a code never reaches the log.
          { _id: 'a@b.co', conversions: 1, gmv: 10, payout: 1 },
        ],
        currencyShare: [
          // 29.99 counted for the share, 30.00 for the commission.
          { _id: 'THB', commission: 2999, memberCashback: 2100 },
          { _id: 'USD', commission: 200, memberCashback: 140 },
          // Not whole satang: not this file's sums.
          { _id: 'MYR', commission: 100, memberCashback: 70.5 },
          { _id: 'SGD', commission: 100.5, memberCashback: 70 },
          { _id: 'VND', commission: 100, memberCashback: 'x' },
          // PHP has commission but no share row at all.
          { _id: 'a@b.co', commission: 99, memberCashback: 70 },
        ],
        priorCurrencyBreakdown: [
          { _id: 'THB', conversions: 1, gmv: 10, payout: 1 },
        ],
        priorCurrencyShare: [
          { _id: 'THB', commission: 101, memberCashback: 70 },
        ],
      });

      const result = await shareService.getInsights(
        '30d',
        HQ,
        undefined,
        SHARE,
      );

      expect(result.currencyBreakdown).toEqual([
        { currency: 'THB', conversions: 2, gmv: 200, payout: 30 },
        {
          currency: 'USD',
          conversions: 1,
          gmv: 20,
          payout: 2,
          memberCashback: 1.4,
          gogocashShare: 0.6,
        },
        { currency: 'MYR', conversions: 1, gmv: 10, payout: 1 },
        { currency: 'SGD', conversions: 1, gmv: 10, payout: 1 },
        { currency: 'VND', conversions: 1, gmv: 10, payout: 1 },
        { currency: 'PHP', conversions: 1, gmv: 10, payout: 1 },
        { currency: 'A@B.CO', conversions: 1, gmv: 10, payout: 1 },
      ]);
      expect(result.priorCurrencyBreakdown).toEqual([
        { currency: 'THB', conversions: 1, gmv: 10, payout: 1 },
      ]);
      expect(warn.mock.calls).toEqual([
        [
          "GoGoCash's share left out on 7 line(s): THB this period: commission differs, MYR this period: not whole satang, SGD this period: not whole satang, VND this period: not whole satang, PHP this period: commission differs, UNKNOWN this period: commission differs, THB period before: commission differs",
        ],
      ]);
    });

    it('insights > given two stored codes that show as one label > then each line takes its own share row by the stored code', async () => {
      primeInsights({
        currencyBreakdown: [
          { _id: 'US  D', conversions: 1, gmv: 10, payout: 1 },
          { _id: 'US D', conversions: 1, gmv: 10, payout: 2 },
        ],
        currencyShare: [
          { _id: 'US D', commission: 200, memberCashback: 150 },
          { _id: 'US  D', commission: 100, memberCashback: 70 },
        ],
      });

      const result = await shareService.getInsights(
        '30d',
        HQ,
        undefined,
        SHARE,
      );

      expect(
        result.currencyBreakdown.map((line) => [
          line.currency,
          line.payout,
          line.memberCashback,
          line.gogocashShare,
        ]),
      ).toEqual([
        ['US D', 1, 0.7, 0.3],
        ['US D', 2, 1.5, 0.5],
      ]);
    });

    it.each([
      [
        'no Fee Structure',
        () => Promise.resolve(null),
        "GoGoCash's share left out: there is no Fee Structure",
      ],
      [
        'no Max cap',
        () => Promise.resolve({ system: 30 }),
        "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap",
      ],
      [
        'a fee as text',
        () => Promise.resolve({ system: '30', max_cap: 1000 }),
        "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap",
      ],
      [
        'a fee that is not finite',
        () => Promise.resolve({ system: Infinity, max_cap: 1000 }),
        "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap",
      ],
      [
        'a Max cap that is not finite',
        () => Promise.resolve({ system: 30, max_cap: Infinity }),
        "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap",
      ],
      [
        'a Max cap that is not a number',
        () => Promise.resolve({ system: 30, max_cap: Number.NaN }),
        "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap",
      ],
      [
        'a failed read',
        () => Promise.reject(new Error('fee read failed on host db.internal')),
        "GoGoCash's share left out: the Fee Structure read failed (Error)",
      ],
    ])(
      'insights > given %s > then no line carries the share, the share read is never sent, one warning gives the reason, and the dashboard still answers',
      async (_label, read, reason) => {
        feeReads(read as () => Promise<unknown>);
        primeInsights(
          {
            currencyBreakdown: [
              { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
              // No commission: a share of 0 would still be a guess.
              { _id: 'MYR', conversions: 1, gmv: 0, payout: 0 },
            ],
            priorCurrencyBreakdown: [
              { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
            ],
          },
          'not sent',
        );

        const result = await shareService.getInsights(
          '30d',
          HQ,
          undefined,
          SHARE,
        );

        expect(result.currencyBreakdown).toEqual([
          { currency: 'THB', conversions: 1, gmv: 100, payout: 10 },
          { currency: 'MYR', conversions: 1, gmv: 0, payout: 0 },
        ]);
        expect(result.priorCurrencyBreakdown).toEqual([
          { currency: 'THB', conversions: 1, gmv: 100, payout: 10 },
        ]);
        expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls).toEqual([[reason]]);
      },
    );

    it('insights > given a service built without the Fee Structure model > then no line carries the share and no share read is sent', async () => {
      primeInsights(
        {
          currencyBreakdown: [
            { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
          ],
        },
        'not sent',
      );

      const result = await service.getInsights('30d', HQ, undefined, SHARE);

      expect(result.currencyBreakdown).toEqual([
        { currency: 'THB', conversions: 1, gmv: 100, payout: 10 },
      ]);
      expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
    });

    it('insights > given the All range > then there is no period before, so every share row is this period', async () => {
      primeInsights({
        currencyBreakdown: [
          { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
        ],
        currencyShare: [{ _id: 'THB', commission: 1000, memberCashback: 700 }],
      });

      const result = await shareService.getInsights(
        'all',
        HQ,
        undefined,
        SHARE,
      );

      expect(result.priorCurrencyBreakdown).toBeNull();
      expect(result.currencyBreakdown[0]).toMatchObject({
        memberCashback: 7,
        gogocashShare: 3,
      });
      const stages = sharePipeline();
      expect(stages[0]).toEqual(mainPipeline()[0]);
      expect((groupOf(stages)._id as Record<string, unknown>).period).toBe(
        'current',
      );
      // No period before, so no gap to leave out (#5540).
      expect(stages[1].$match).not.toHaveProperty('$or');
    });

    it("pipelines > the share read takes the commission's own orders: same scope, both windows, same statuses, same currency key", async () => {
      primeInsights({});

      await shareService.getInsights('30d', HQ, undefined, SHARE);

      const stages = sharePipeline();
      const facet = mainFacet();
      // The main read's own first stage: both windows, the request's
      // countries, never a quest reward.
      expect(stages[0]).toEqual(mainPipeline()[0]);
      const current = facet.currencyBreakdown[0].$match.datetime_conversion;
      const prior = facet.priorCurrencyBreakdown[0].$match.datetime_conversion;
      expect(stages[0].$match).toMatchObject({
        datetime_conversion: { $gte: prior.$gte, $lte: current.$lte },
      });
      // #5540: the window before ends at this window's minute a period
      // earlier, 19:00 on 18/06 in Bangkok, and this window starts at 00:00
      // on 19/06. Each order is in one window, and the status match drops
      // an order between the two, so it is in neither and is not priced.
      expect(prior.$lte).toEqual(new Date('2026-06-18T12:00:00.000Z'));
      expect(current.$gte).toEqual(new Date('2026-06-18T17:00:00.000Z'));
      const period = (groupOf(stages)._id as Record<string, unknown>).period;
      const at = (date: Date) => keyOf(period, { datetime_conversion: date });
      expect(at(current.$gte)).toBe('current');
      expect(at(current.$lte)).toBe('current');
      expect(at(prior.$lte)).toBe('prior');
      expect(at(prior.$gte)).toBe('prior');
      expect((stages[1].$match as Record<string, unknown>).$or).toEqual([
        { datetime_conversion: { $gte: new Date('2026-06-18T17:00:00.000Z') } },
        { datetime_conversion: { $lte: new Date('2026-06-18T12:00:00.000Z') } },
      ]);
      expect((groupOf(stages)._id as Record<string, unknown>).currency).toEqual(
        groupOf(facet.currencyBreakdown)._id,
      );
      const rows = [
        { currency: 'THB', conversion_status: 'approved', payout: 24.958 },
        { currency: ' thb ', conversion_status: ' PAID ', payout: 0.999 },
        { currency: 'THB', conversion_status: 'Pending', payout: 1 },
        { currency: 'THB', conversion_status: 'reversed', payout: 5 },
        { currency: 'THB', conversion_status: 'rejected', payout: 5 },
        { currency: 'THB', conversion_status: 'quarantined', payout: 5 },
        { currency: 'THB', payout: 5 },
      ];
      const keep = (stages[1].$match as Record<string, unknown>).$expr;
      const kept = rows.filter((row) => keeps(keep, row));
      expect(kept.map((row) => row.conversion_status)).toEqual([
        'approved',
        ' PAID ',
        'Pending',
      ]);
      // The commission it adds (whole satang) is the line's payout.
      const share = groupOf(stages);
      const money = groupOf(facet.currencyBreakdown);
      expect(sumAccumulator(share.commission, kept)).toBe(2694);
      expect(cutMoneyToMinor(sumAccumulator(money.payout, rows))).toBe(2694);
      // The offer join comes after the status cut, so only those orders
      // reach it.
      const lookupAt = stages.findIndex((stage) => '$lookup' in stage);
      expect(lookupAt).toBeGreaterThan(1);
    });

    it('pipelines > the share read prices each order exactly as the wallet does, through the wallet join', async () => {
      primeInsights({});

      await shareService.getInsights('30d', HQ, undefined, SHARE);

      const stages = sharePipeline();
      expect(
        PAYOUT_PARITY_CASES.map(({ name, conversion }) => [
          name,
          payoutNewOf(stages, conversion, PRICED_AT),
        ]),
      ).toEqual(PAYOUT_PARITY_CASES.map(({ name, wallet }) => [name, wallet]));
      // The offer join is the wallet's: pinned to the conversion's source.
      const lookup = stages.find(
        (stage: Record<string, unknown>) => '$lookup' in stage,
      )!.$lookup as Record<string, unknown> & { pipeline: unknown[] };
      expect(lookup.from).toBe('offers');
      expect(lookup.as).toBe('offer');
      expect(lookup.let).toEqual(buildConversionOfferLookupVariables());
      expect(lookup.pipeline[0]).toEqual({
        $match: {
          $expr: {
            $and: [
              { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
              { $eq: ['$offer_id', '$$oid'] },
            ],
          },
        },
      });
      expect(lookup.pipeline).toContainEqual({ $limit: 1 });
      expect(stages).toContainEqual({
        $unwind: { path: '$offer', preserveNullAndEmptyArrays: true },
      });
    });

    it("pipelines > each member's order adds its wallet amount cut to whole satang; none, null, 0 or below adds 0", async () => {
      primeInsights({});

      await shareService.getInsights('30d', HQ, undefined, SHARE);

      const group = groupOf(sharePipeline());
      const paid = (payoutNew: unknown) =>
        sumAccumulator(group.memberCashback, [{ payoutNew, user_id: MEMBER }]);
      // 50.935 x 0.7 = 35.6545: cut to 35.65, never rounded to 35.66.
      expect(paid(35.6545)).toBe(3565);
      expect(paid(1400)).toBe(140000);
      expect(paid(0.999)).toBe(99);
      // Binary dust: 1.13 x 100 is 112.99999999999999 and 0.29 x 100 is
      // 28.999999999999996. Both are whole satang already.
      expect(paid(1.13)).toBe(113);
      expect(paid(0.29)).toBe(29);
      expect(paid(0)).toBe(0);
      expect(paid(-3.5)).toBe(0);
      expect(paid(null)).toBe(0);
      expect(paid(undefined)).toBe(0);
      expect(paid('12')).toBe(0);
      // Every parity order added up as whole satang.
      const rows = PAYOUT_PARITY_CASES.map(({ wallet }) => ({
        payoutNew: wallet,
        user_id: MEMBER,
      }));
      expect(sumAccumulator(group.memberCashback, rows)).toBe(
        PAYOUT_PARITY_CASES.reduce(
          (sum, { wallet }) => sum + cutMoneyToMinor(wallet),
          0,
        ),
      );
      // The commission: each order cut to whole satang, as the line's payout.
      expect(
        sumAccumulator(group.commission, [
          { payout: 24.958 },
          { payout: '0.999' },
          { payout: null },
          { payout: 1.13 },
        ]),
      ).toBe(2707);
    });

    it("pipelines > an order no member's wallet holds adds 0 cashback, so its whole commission is GoGoCash's; the wallet's own two keys count", async () => {
      primeInsights({});

      await shareService.getInsights('30d', HQ, undefined, SHARE);

      const group = groupOf(sharePipeline());
      const hex = MEMBER.toString();
      const paid = (owner: Record<string, unknown>) =>
        sumAccumulator(group.memberCashback, [{ payoutNew: 7, ...owner }]);
      // The wallet's keys (buildUserConversionScopeFilter): an ObjectId
      // user_id, or an aff_sub1 of exactly `user_id:<id>`.
      expect(paid({ user_id: MEMBER })).toBe(700);
      expect(paid({ aff_sub1: `user_id:${hex}` })).toBe(700);
      expect(paid({ user_id: MEMBER, aff_sub1: 'user_id:guest' })).toBe(700);
      // No wallet reads these.
      expect(paid({})).toBe(0);
      expect(paid({ user_id: null, aff_sub1: null })).toBe(0);
      expect(paid({ aff_sub1: 'user_id:guest' })).toBe(0);
      expect(paid({ aff_sub1: 'partner-link' })).toBe(0);
      expect(paid({ user_id: hex })).toBe(0);
      expect(paid({ aff_sub1: `user_id:${hex.toUpperCase()}` })).toBe(0);
      expect(paid({ aff_sub1: ` user_id:${hex}` })).toBe(0);
      expect(paid({ aff_sub1: `user_id:${hex}\n` })).toBe(0);
      expect(paid({ aff_sub1: `user_id:${hex}0` })).toBe(0);
      expect(paid({ aff_sub1: 12345 })).toBe(0);
    });

    it('pipelines > a commission stored as text is priced as the number the commission adds, so the wallet stages never do arithmetic on text', async () => {
      primeInsights({});

      await shareService.getInsights('30d', HQ, undefined, SHARE);

      const stages = sharePipeline();
      const walletStart = stages.findIndex(
        (stage) =>
          '$addFields' in stage &&
          'max_cap' in (stage.$addFields as Record<string, unknown>),
      );
      expect(walletStart).toBeGreaterThan(0);
      // MongoDB refuses `$multiply` and `$subtract` on text, which would fail
      // the share read. One stage before the wallet's turns the commission
      // into the number the commission sum adds.
      const before = stages
        .slice(0, walletStart)
        .filter((stage) => '$addFields' in stage);
      expect(before).toHaveLength(1);
      const fields = before[0].$addFields as Record<string, unknown>;
      expect(Object.keys(fields)).toEqual(['payout']);
      const asNumber = (payout: unknown) =>
        sumAccumulator({ $sum: fields.payout }, [{ payout }]);
      expect(asNumber('2000')).toBe(2000);
      expect(asNumber(24.958)).toBe(24.958);
      expect(asNumber('not a number')).toBe(0);
      expect(asNumber(null)).toBe(0);
      expect(asNumber(undefined)).toBe(0);
      // The wallet then prices that number, and the commission adds the same.
      expect(
        payoutNewOf(
          stages,
          {
            payout: asNumber('2000'),
            datetime_conversion: PRICED_AT,
            offer: { max_cap: 50 },
          },
          PRICED_AT,
        ),
      ).toBe(50);
      expect(
        sumAccumulator(groupOf(stages).commission, [{ payout: '2000' }]),
      ).toBe(200000);
    });

    it('pipelines > every conversion field the share stages read is kept by its projection, and every offer field the join keeps', async () => {
      const saved = {
        lock: process.env.CASHBACK_LOCK_ENABLED,
        upsize: process.env.UPSIZE_MAX_CAP_ENFORCE_FROM,
      };
      // Both switches on, so the stages read every field they can.
      process.env.CASHBACK_LOCK_ENABLED = '1';
      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = '2026-08-01T00:00:00.000Z';
      try {
        primeInsights({});
        await shareService.getInsights('30d', HQ, undefined, SHARE);
      } finally {
        for (const [key, value] of [
          ['CASHBACK_LOCK_ENABLED', saved.lock],
          ['UPSIZE_MAX_CAP_ENFORCE_FROM', saved.upsize],
        ] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }

      const pipeline = sharePipeline();
      const projectAt = pipeline.findIndex((stage) => '$project' in stage);
      expect(projectAt).toBe(2);
      const projected = new Set(
        Object.keys(pipeline[projectAt].$project as Record<string, unknown>),
      );
      const stages = pipeline.slice(projectAt + 1);
      const lookup = stages.find((stage) => '$lookup' in stage)!
        .$lookup as Record<string, unknown> & {
        pipeline: Record<string, unknown>[];
      };
      const offerKept = new Set(
        Object.keys(
          lookup.pipeline.find((stage) => '$project' in stage)!
            .$project as Record<string, unknown>,
        ),
      );
      const added = new Set<string>();
      const missing: string[] = [];
      const offerMissing: string[] = [];
      const read: string[] = [];
      for (const stage of stages) {
        const [op, spec] = Object.entries(stage)[0] as [
          string,
          Record<string, unknown>,
        ];
        // The join's inner pipeline reads offers, not conversions.
        const paths = fieldPaths(op === '$lookup' ? spec.let : spec);
        for (const path of paths) {
          read.push(path);
          const [root, child] = path.split('.');
          if (root === 'offer' && child && !offerKept.has(child)) {
            offerMissing.push(path);
          }
          if (!projected.has(root) && !added.has(root)) missing.push(path);
        }
        if (op === '$lookup') added.add(String(spec.as));
        if (op === '$addFields') {
          for (const name of Object.keys(spec)) added.add(name);
        }
      }
      expect(missing).toEqual([]);
      expect(offerMissing).toEqual([]);
      // Sanity: the walk saw the fields the switches add, and the owner keys.
      expect(read).toEqual(
        expect.arrayContaining([
          'locked_cashback',
          'terms_fee_percent',
          'upsize_max_cap_snapshot',
          'offer.max_cap',
          'offer.upsize_max_cap',
          'catalog_max_cap',
          'createdAt',
          'user_id',
          'aff_sub1',
          'datetime_conversion',
        ]),
      );
      // The raw partner payload never enters the share read.
      expect(projected.has('raw')).toBe(false);
    });

    it("pipelines > given MAX_CAP_ENFORCE_FROM > then the share read prices with the wallet's own Max cap start: an order before it is not held to a Max cap", async () => {
      const saved = process.env.MAX_CAP_ENFORCE_FROM;
      // A start after PRICED_AT (the default start is before it).
      const start = new Date('2026-12-01T00:00:00.000Z');
      process.env.MAX_CAP_ENFORCE_FROM = start.toISOString();
      let wallet: unknown[];
      try {
        primeInsights({});
        await shareService.getInsights('30d', HQ, undefined, SHARE);
        wallet = buildConversionPayoutStages({
          feeSystemPercent: PAYOUT_PARITY_FEE.system,
          feeMaxCap: PAYOUT_PARITY_FEE.max_cap,
          maxCapEnforceFrom: resolveMaxCapEnforceFrom(
            process.env.MAX_CAP_ENFORCE_FROM,
          ),
        });
      } finally {
        if (saved === undefined) delete process.env.MAX_CAP_ENFORCE_FROM;
        else process.env.MAX_CAP_ENFORCE_FROM = saved;
      }

      const stages = sharePipeline();
      // The wallet's own stages for that start, in order.
      const at = stages.findIndex(
        (stage) => JSON.stringify(stage) === JSON.stringify(wallet[0]),
      );
      expect(at).toBeGreaterThan(0);
      expect(stages.slice(at, at + wallet.length)).toEqual(wallet);
      const order = (when: Date) => ({
        payout: 2000,
        datetime_conversion: when,
        offer: { max_cap: 50 },
      });
      // Before the start: the fee only (2000 less 30%), no Max cap.
      expect(payoutNewOf(stages, order(PRICED_AT), PRICED_AT)).toBe(1400);
      // From the start: held to the offer's Max cap.
      const after = new Date('2026-12-02T00:00:00.000Z');
      expect(payoutNewOf(stages, order(after), after)).toBe(50);
    });

    it('logs > given stored currency text that only starts with a code > then the warning names it UNKNOWN, never the stored text', async () => {
      primeInsights({
        currencyBreakdown: [
          { _id: 'THB john@x.co', conversions: 1, gmv: 10, payout: 1 },
        ],
        currencyShare: [
          { _id: 'THB john@x.co', commission: 99, memberCashback: 70 },
        ],
      });

      await shareService.getInsights('30d', HQ, undefined, SHARE);

      expect(warn.mock.calls).toEqual([
        [
          "GoGoCash's share left out on 1 line(s): UNKNOWN this period: commission differs",
        ],
      ]);
    });

    it.each([
      ['a codeName with a space', 'Max time on db.internal'],
      [
        'a codeName that only starts with a word',
        'MaxTimeMSExpired:db.internal',
      ],
      ['a codeName of a word and a newline', 'MaxTimeMSExpired\n'],
      ['an empty codeName', ''],
      ['a codeName that is not text', 50],
    ])(
      'logs > given a failed share read with %s > then the warning names the error name only',
      async (_label, codeName) => {
        primeInsights(
          {
            currencyBreakdown: [
              { _id: 'THB', conversions: 1, gmv: 100, payout: 10 },
            ],
          },
          'not sent',
        );
        conversionModel.aggregate.mockRejectedValueOnce(
          Object.assign(new Error('failed on host db.internal'), {
            name: 'MongoServerError',
            codeName,
          }),
        );

        await shareService.getInsights('30d', HQ, undefined, SHARE);

        expect(warn.mock.calls).toEqual([
          [
            "GoGoCash's share left out: the share read failed (MongoServerError)",
          ],
        ]);
      },
    );
  });

  // #3113: a returned bank transfer released its reservation like a reject.
  // It is neither owed nor paid, so it counts with the rejected requests,
  // adds nothing to the financial totals, and is not an unknown status.
  it('folds returned transfers into the rejected bucket without money or an unknown-status alert', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([
      { _id: 'rejected', count: 2, totalAmount: 300 },
      { _id: 'returned', count: 1, totalAmount: 120 },
    ]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('30d');

    expect(result.withdrawByStatus.rejected).toEqual({ count: 3, total: 0 });
    expect(result.alerts).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'withdraw-status-unknown' }),
      ]),
    );
  });

  it('returns null prior user and conversion KPIs for all range', async () => {
    userModel.countDocuments
      .mockResolvedValueOnce(11)
      .mockResolvedValueOnce(11)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    myCashbackModel.countDocuments
      .mockResolvedValueOnce(7)
      .mockResolvedValueOnce(7);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('all');

    expect(result.kpis.prior).toBeNull();
    // 4 insights counts ('all' range skips the prior-window count) plus the
    // growth_truth registered_users count.
    expect(userModel.countDocuments).toHaveBeenCalledTimes(5);
    expect(myCashbackModel.countDocuments).toHaveBeenCalledTimes(2);
  });

  it('uses deterministic zero and empty values when collections have no rows', async () => {
    userModel.countDocuments.mockResolvedValue(0);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);
    withdrawModel.countDocuments.mockResolvedValueOnce(0);

    const result = await service.getInsights('unexpected');

    expect(result.range).toBe('30d');
    expect(result.kpis.current).toEqual({
      gogocashUsers: 0,
      mycashbackUsers: 0,
      conversionCount: 0,
      conversionTotalPayout: 0,
      conversionTotalSaleAmount: 0,
    });
    expect(result.withdrawByStatus).toEqual({
      pending: { count: 0, total: 0, oldestAt: null },
      approved: { count: 0, total: 0 },
      rejected: { count: 0, total: 0 },
    });
    expect(result.conversionsByStatus).toEqual({});
    expect(result.topOffers).toEqual([]);
    expect(result.networkBreakdown).toEqual([]);
    expect(result.alerts).toEqual([]);
    expect(result.statistics.month.categories).toEqual([]);
    expect(result.quests.rows).toEqual([]);
  });

  describe('growth_truth block (proposed definitions, founder sign-off pending)', () => {
    // Minimal successful insights response so growth assertions are the only
    // thing each test exercises. Fake timers pin now = 2026-07-18T12:00:00Z:
    // trailing 30d starts 2026-06-18T12:00:00Z, last 7d starts
    // 2026-07-11T12:00:00Z, D30 cohort window is [2026-06-11, 2026-06-18).
    const mockInsightsBaseline = () => {
      userModel.countDocuments.mockImplementation(
        (filter?: Record<string, unknown>) =>
          Promise.resolve(filter && 'disabled' in filter ? 800 : 0),
      );
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValue([]);
      withdrawModel.aggregate.mockResolvedValue([]);
    };

    it('computes registered_users, mau and monthly_shoppers from distinct activity queries', async () => {
      mockInsightsBaseline();
      // MAU deeplink leg (mint OR click in window) sees u1+u2; the shopper
      // click leg (click_date only) sees just u1.
      deeplinkModel.distinct.mockImplementation((_field, filter) =>
        Promise.resolve('$or' in (filter as object) ? ['u1', 'u2'] : ['u1']),
      );
      // MAU counts any attributed conversion (u2, u3); monthly shoppers use
      // the commercial scope, which drops the quest-synthetic row for u2.
      conversionModel.distinct.mockImplementation((_field, filter) =>
        Promise.resolve(
          'quest_synthetic_reward' in (filter as object)
            ? ['u3']
            : ['u2', 'u3'],
        ),
      );
      pointModel.distinct.mockResolvedValue(['u4']);
      withdrawModel.distinct.mockResolvedValue(['u2']);

      const result = await service.getInsights('30d');

      expect(result.growth_truth).toMatchObject({
        registered_users: 800,
        mau: 4, // u1, u2, u3, u4
        monthly_shoppers: 2, // u1 clicked, u3 has a commercial conversion
      });
      expect(result.growth_truth?.activity_basis.collections).toEqual([
        'deeplinks',
        'conversions',
        'points',
        'withdraws',
      ]);
      // The block must state its own undercount: browse-only members leave no
      // write in any consulted collection.
      expect(result.growth_truth?.activity_basis.note).toMatch(/browse-only/);
      expect(userModel.countDocuments).toHaveBeenCalledWith({
        disabled: { $ne: true },
      });
      // Conversion legs stay on the indexed datetime_conversion field and
      // require a parsed user reference.
      expect(conversionModel.distinct).toHaveBeenCalledWith(
        'user_id',
        expect.objectContaining({
          datetime_conversion: {
            $gte: new Date('2026-06-18T12:00:00.000Z'),
            $lte: new Date('2026-07-18T12:00:00.000Z'),
          },
          user_id: { $type: 'objectId' },
        }),
      );
    });

    it('returns a null d30 retention with reason when the cohort is under 50 users', async () => {
      mockInsightsBaseline();
      const cohort = Array.from({ length: 49 }, (_, i) => `cohort-${i}`);
      userModel.distinct.mockResolvedValue(cohort);
      // Plenty of recent activity — the guard must still refuse to compute a
      // percentage at n=49.
      deeplinkModel.distinct.mockResolvedValue(cohort);

      const result = await service.getInsights('30d');

      expect(result.growth_truth?.d30_retention).toMatchObject({
        cohort_size: 49,
        retained: null,
        rate_pct: null,
        reason: 'cohort_too_small',
      });
    });

    it('computes the d30 retention share once the cohort reaches 50 users', async () => {
      mockInsightsBaseline();
      const cohort = Array.from({ length: 50 }, (_, i) => `cohort-${i}`);
      const retainedIds = cohort.slice(0, 10);
      userModel.distinct.mockResolvedValue(cohort);
      const last7FromMs = new Date('2026-07-11T12:00:00.000Z').getTime();
      deeplinkModel.distinct.mockImplementation((_field, rawFilter) => {
        const filter = rawFilter as {
          $or?: { createdAt?: { $gte?: Date } }[];
        };
        const from = filter.$or?.[0]?.createdAt?.$gte;
        return Promise.resolve(
          from && from.getTime() === last7FromMs ? retainedIds : [],
        );
      });

      const result = await service.getInsights('30d');

      expect(result.growth_truth?.d30_retention).toMatchObject({
        cohort_size: 50,
        retained: 10,
        rate_pct: 20,
        reason: null,
      });
      // Cohort = registered 30-37 days before now: [now-37d, now-30d).
      expect(userModel.distinct).toHaveBeenCalledWith('_id', {
        createdAt: {
          $gte: new Date('2026-06-11T12:00:00.000Z'),
          $lt: new Date('2026-06-18T12:00:00.000Z'),
        },
      });
    });

    it('serves growth_truth from the in-process cache without re-running aggregations', async () => {
      mockInsightsBaseline();
      const cachedBlock = { registered_users: 123, mau: 45 };
      cacheManager.get.mockResolvedValue(cachedBlock);

      const result = await service.getInsights('30d');

      expect(result.growth_truth).toBe(cachedBlock);
      expect(userModel.distinct).not.toHaveBeenCalled();
      expect(deeplinkModel.distinct).not.toHaveBeenCalled();
      expect(conversionModel.distinct).not.toHaveBeenCalled();
      expect(cacheManager.set).not.toHaveBeenCalled();
    });

    it('stores the computed block in the cache for 10 minutes', async () => {
      mockInsightsBaseline();

      const result = await service.getInsights('30d');

      expect(result.growth_truth).toBeDefined();
      expect(cacheManager.set).toHaveBeenCalledWith(
        'admin:dashboard:growth-truth:v1',
        result.growth_truth,
        600_000,
      );
    });

    it('omits growth_truth and keeps the dashboard alive when an activity query fails', async () => {
      mockInsightsBaseline();
      deeplinkModel.distinct.mockRejectedValue(
        new Error('deeplinks unavailable'),
      );

      const result = await service.getInsights('30d');

      expect(cacheManager.get).toHaveBeenCalledWith(
        'admin:dashboard:growth-truth:v1',
      );
      expect(result.growth_truth).toBeUndefined();
      expect(result.range).toBe('30d');
      expect(result.kpis.current.gogocashUsers).toBe(0);
      expect(cacheManager.set).not.toHaveBeenCalled();
    });
  });

  it('scopes user and conversion totals to the caller countrySet', async () => {
    userModel.countDocuments.mockResolvedValue(4);
    myCashbackModel.countDocuments.mockResolvedValue(0);
    conversionModel.aggregate.mockResolvedValueOnce([{}]);
    withdrawModel.aggregate.mockResolvedValueOnce([]);

    await service.getStats({
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    });
    expect(userModel.countDocuments).toHaveBeenCalledWith({
      market: { $in: ['TH', null] },
    });

    await service.getSummary({
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    });
    expect(conversionModel.aggregate).toHaveBeenCalledWith([
      {
        $match: {
          quest_synthetic_reward: { $ne: true },
          offer_name: { $ne: 'reward_conversion_quest' },
          market: { $in: ['TH', null] },
        },
      },
      expect.any(Object),
    ]);
    expect(withdrawModel.aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([
        { $match: { currency: 'THB', market: { $in: ['TH', null] } } },
      ]),
    );
  });

  /*
   * #4965: the Platform dashboard's "Waiting on member bank details" task
   * reads its count and money from this answer, one line per currency, and no
   * longer downloads the waiting withdrawals to add them up. The read runs on
   * rows in `dashboard-awaiting-payout-details.mongo.spec.ts`; this pins the
   * stages it sends, its bound, and how its answer is read.
   */
  describe('waiting on member bank details (#4965)', () => {
    let warn: jest.SpyInstance;

    beforeEach(() => {
      cacheManager.get.mockResolvedValue({ cached: true });
      userModel.countDocuments.mockResolvedValue(0);
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValue([{}]);
      withdrawModel.aggregate.mockReset();
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      warn.mockRestore();
      withdrawModel.aggregate.mockReset();
    });

    /** The status buckets first, as on main; then the bank-details read. */
    function primeWithdrawReads(statusRows: unknown[], awaiting: unknown) {
      withdrawModel.aggregate
        .mockResolvedValueOnce(statusRows)
        .mockImplementationOnce(() =>
          awaiting instanceof Error
            ? Promise.reject(awaiting)
            : Promise.resolve(awaiting),
        );
    }

    /** Every stage the read sends, for the scope it is given. */
    function expectedStages(scope: Record<string, unknown> = {}) {
      /** One amount cut to whole satang (`cutMoneyToMinorExpression`). */
      const cutMinor = (field: string) => ({
        $trunc: {
          $round: [
            {
              $multiply: [
                {
                  $convert: {
                    input: field,
                    to: 'double',
                    onError: 0,
                    onNull: 0,
                  },
                },
                100,
              ],
            },
            6,
          ],
        },
      });
      return [
        {
          $match: {
            status: 'awaiting_payout_details',
            // A request's own row, never its MyCashback half.
            parent_withdraw_id: null,
            mycashback_voided_at: null,
            ...scope,
          },
        },
        {
          // Every live half still to be sent, whatever its market.
          $lookup: {
            from: 'withdraws',
            localField: '_id',
            foreignField: 'parent_withdraw_id',
            pipeline: [
              {
                $match: {
                  mycashback_voided_at: null,
                  // Only while its money is still to be sent (L4, L5).
                  $expr: {
                    $in: [
                      {
                        $toLower: {
                          $trim: {
                            input: {
                              $convert: {
                                input: '$status',
                                to: 'string',
                                onError: '',
                                onNull: '',
                              },
                            },
                          },
                        },
                      },
                      ['pending', 'awaiting_payout_details'],
                    ],
                  },
                },
              },
              { $project: { _id: 0, amount_total: 1 } },
            ],
            as: 'halves',
          },
        },
        {
          $group: {
            _id: {
              $toUpper: {
                $trim: {
                  input: {
                    $convert: {
                      input: '$currency',
                      to: 'string',
                      onError: '',
                      onNull: '',
                    },
                  },
                },
              },
            },
            count: { $sum: 1 },
            minor: {
              $sum: {
                $add: [
                  cutMinor('$amount_total'),
                  {
                    $sum: {
                      $map: {
                        input: '$halves',
                        as: 'half',
                        in: cutMinor('$$half.amount_total'),
                      },
                    },
                  },
                ],
              },
            },
          },
        },
        { $sort: { count: -1, _id: 1 } },
      ];
    }

    it('given 150 waiting requests in two currencies > then one line per currency, its requests and its money from whole satang, never added across currencies', async () => {
      primeWithdrawReads(
        [],
        [
          // 100 requests of 10.559 THB, each cut to 10.55: 105,500 satang.
          { _id: 'THB', count: 100, minor: 105_500 },
          // 50 requests of 1.999 USD, each cut to 1.99: 9,950 cents.
          { _id: 'USD', count: 50, minor: 9_950 },
        ],
      );

      const result = await service.getInsights('30d', HQ);

      expect(result.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'THB', count: 100, total: 1055 },
        { currency: 'USD', count: 50, total: 99.5 },
      ]);
      expect(JSON.stringify(result)).not.toContain('1154.5');
      expect(warn).not.toHaveBeenCalled();
    });

    it('given a request stored with no currency > then its line is UNKNOWN, never THB', async () => {
      primeWithdrawReads([], [{ _id: '', count: 1, minor: 350 }]);

      const result = await service.getInsights('30d', HQ);

      expect(result.awaitingPayoutDetailsByCurrency).toEqual([
        { currency: 'UNKNOWN', count: 1, total: 3.5 },
      ]);
    });

    it('given no request waits > then the figure is an empty list, not null', async () => {
      primeWithdrawReads([], []);

      const result = await service.getInsights('30d', HQ);

      expect(result.awaitingPayoutDetailsByCurrency).toEqual([]);
    });

    it('sends one read of its own after the status buckets, bounded: requests only, each with its live MyCashback halves, self-voided rows left out', async () => {
      primeWithdrawReads([], []);

      await service.getInsights('30d', HQ);

      expect(withdrawModel.aggregate).toHaveBeenCalledTimes(2);
      // The status buckets are sent first and as before.
      expect(withdrawModel.aggregate.mock.calls[0][0][0]).toEqual({
        $match: { currency: 'THB' },
      });
      expect(withdrawModel.aggregate.mock.calls[0]).toHaveLength(1);
      const [pipeline, options] = withdrawModel.aggregate.mock.calls[1];
      expect(pipeline).toEqual(expectedStages());
      expect(options).toEqual({ maxTimeMS: 3_000 });
    });

    it("adds a half only while its money is still to be sent: the ledger's unsent reserved statuses, trimmed and lower case, never released or settled (delta reviews L4 and L5)", async () => {
      primeWithdrawReads([], []);

      await service.getInsights('30d', HQ);

      const lookup = withdrawModel.aggregate.mock.calls[1][0][1].$lookup;
      const held = lookup.pipeline[0].$match.$expr.$in;
      expect(held[0]).toEqual({
        $toLower: {
          $trim: {
            input: {
              $convert: {
                input: '$status',
                to: 'string',
                onError: '',
                onNull: '',
              },
            },
          },
        },
      });
      expect(held[1]).toEqual(['pending', 'awaiting_payout_details']);
      // The ledger's own rule for reserved but not yet sent.
      expect(held[1]).toEqual(
        WITHDRAW_KNOWN_STATUSES.filter((status) =>
          isUnsentReservedWithdrawStatus(status),
        ),
      );
      for (const gone of [
        'rejected',
        'returned',
        'approved',
        'paid',
        'completed',
      ]) {
        expect(held[1]).not.toContain(gone);
      }
    });

    it.each([
      ['a Thai admin', ['TH'], { market: { $in: ['TH', null] } }],
      ['a Vietnamese admin', ['VN'], { market: { $in: ['VN'] } }],
      ['a Mekong lead', ['TH', 'VN'], { market: { $in: ['TH', 'VN', null] } }],
    ])(
      'given %s > then the read is narrowed to their countries',
      async (_label, countrySet, scope) => {
        primeWithdrawReads([], []);

        await service.getInsights('30d', {
          scope: { kind: 'country', countryCodes: countrySet },
          countrySet,
        });

        expect(withdrawModel.aggregate.mock.calls[1][0]).toEqual(
          expectedStages(scope),
        );
      },
    );

    it('given the read fails or runs out of time > then the figure is null, the rest of the answer is unchanged, and the log names the failure, never its message', async () => {
      const statusRows = [
        {
          _id: 'pending',
          count: 2,
          totalAmount: 300,
          oldestAt: new Date('2026-07-15T08:00:00.000Z'),
        },
        { _id: 'awaiting_payout_details', count: 3, totalAmount: 90 },
      ];
      primeWithdrawReads(statusRows, []);
      const answered = await service.getInsights('30d', HQ);

      const timeout = Object.assign(
        new Error('operation exceeded time limit on db-7.internal'),
        { name: 'MongoServerError', codeName: 'MaxTimeMSExpired' },
      );
      primeWithdrawReads(statusRows, timeout);
      const result = await service.getInsights('30d', HQ);

      expect(result.awaitingPayoutDetailsByCurrency).toBeNull();
      const {
        awaitingPayoutDetailsByCurrency: _a,
        lastUpdated: _l,
        ...rest
      } = result;
      const {
        awaitingPayoutDetailsByCurrency: _b,
        lastUpdated: _m,
        ...before
      } = answered;
      expect(rest).toEqual(before);
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('MongoServerError MaxTimeMSExpired');
      expect(line).not.toContain('db-7.internal');
    });

    it.each([
      [
        'money that is not whole satang',
        [{ _id: 'THB', count: 1, minor: 10.5 }],
      ],
      ['a count that is not whole', [{ _id: 'THB', count: 1.5, minor: 100 }]],
      ['a line with no request', [{ _id: 'THB', count: 0, minor: 100 }]],
      ['an answer that is not rows', { _id: 'THB' }],
    ])(
      'given %s > then the figure is null, never a guessed line',
      async (_label, awaiting) => {
        primeWithdrawReads([], awaiting);

        const result = await service.getInsights('30d', HQ);

        expect(result.awaitingPayoutDetailsByCurrency).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
      },
    );

    it('keeps the bank-details alert as it was: from the status buckets, THB rows only', async () => {
      primeWithdrawReads(
        [{ _id: 'awaiting_payout_details', count: 3, totalAmount: 90 }],
        [{ _id: 'USD', count: 7, minor: 700 }],
      );

      const result = await service.getInsights('30d', HQ);

      const alert = result.alerts.find(
        (row) => row.id === 'withdraw-awaiting-payout-details',
      );
      expect(alert?.body).toBe(
        '3 request(s) are reserved until the member corrects payout details.',
      );
    });
  });

  describe('insights market filter (#3678)', () => {
    const thailandTeam = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const mekongLead = {
      scope: { kind: 'region' as const, regionIds: ['mekong'] },
      countrySet: ['TH', 'VN'],
    };

    beforeEach(() => {
      // growth_truth comes from the cache, so every user count recorded below
      // is one of the insights counts the market has to narrow.
      cacheManager.get.mockResolvedValue({ cached: true });
      userModel.countDocuments.mockResolvedValue(0);
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValue([{}]);
      withdrawModel.aggregate.mockResolvedValue([]);
    });

    /**
     * Every block that carries a market on its rows: member counts (current,
     * prior, new in period, data-quality counts), the registrations facet, the
     * conversion facets (KPIs, statistics, Top brands, By partner) and the
     * withdrawal queue.
     */
    function scopedMatches() {
      const userCounts = userModel.countDocuments.mock.calls.map(
        ([filter]) => filter as Record<string, unknown>,
      );
      expect(userCounts.length).toBeGreaterThanOrEqual(4);
      return {
        userCounts,
        userGrowthFirstStage: userModel.aggregate.mock.calls[0][0][0],
        conversionScope: conversionModel.aggregate.mock.calls[0][0][0].$match,
        withdrawScope: withdrawModel.aggregate.mock.calls[0][0][0].$match,
        // #4965: the bank-details read, every currency.
        awaitingScope: withdrawModel.aggregate.mock.calls[1][0][0].$match,
      };
    }

    function expectEveryBlockNarrowedTo(market: { $in: (string | null)[] }) {
      const matches = scopedMatches();
      for (const filter of matches.userCounts) {
        expect(filter).toMatchObject({ market });
      }
      expect(matches.userGrowthFirstStage).toEqual({ $match: { market } });
      expect(matches.conversionScope).toMatchObject({ market });
      expect(matches.withdrawScope).toEqual({ currency: 'THB', market });
      expect(matches.awaitingScope).toEqual({
        status: 'awaiting_payout_details',
        parent_withdraw_id: null,
        mycashback_voided_at: null,
        market,
      });
    }

    it('given an HQ admin who picks Vietnam > then every market-bearing block is Vietnam only', async () => {
      await service.getInsights('30d', HQ, 'VN');

      expectEveryBlockNarrowedTo({ $in: ['VN'] });
    });

    it('given an HQ admin who picks Thailand > then rows written before markets existed still count as Thailand', async () => {
      await service.getInsights('7d', HQ, 'th');

      expectEveryBlockNarrowedTo({ $in: ['TH', null] });
    });

    it('given an HQ admin who picks a market with no launch > then the dashboard narrows to it rather than widening', async () => {
      await service.getInsights('30d', HQ, 'SG');

      expectEveryBlockNarrowedTo({ $in: ['SG'] });
    });

    it('given a country admin who picks their own market > then the numbers stay on that market', async () => {
      await service.getInsights('30d', thailandTeam, 'TH');

      expectEveryBlockNarrowedTo({ $in: ['TH', null] });
    });

    it('given a region lead who picks one of their countries > then the numbers narrow to that one country', async () => {
      await service.getInsights('30d', mekongLead, 'VN');

      expectEveryBlockNarrowedTo({ $in: ['VN'] });
    });

    it.each([
      ['another market', 'VN'],
      ['a market no one is assigned', 'ZZ'],
    ])(
      'given a country admin who picks %s > then the request is refused before any data is read',
      async (_label, market) => {
        await expect(
          service.getInsights('30d', thailandTeam, market),
        ).rejects.toBeInstanceOf(ForbiddenException);

        expect(userModel.countDocuments).not.toHaveBeenCalled();
        expect(userModel.aggregate).not.toHaveBeenCalled();
        expect(conversionModel.aggregate).not.toHaveBeenCalled();
        expect(withdrawModel.aggregate).not.toHaveBeenCalled();
        expect(cacheManager.get).not.toHaveBeenCalled();
      },
    );

    it('given a region lead who picks a country outside their region > then the request is refused', async () => {
      await expect(
        service.getInsights('30d', mekongLead, 'PH'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
    });

    it.each([undefined, ''])(
      'given an HQ admin and market %p > then nothing is narrowed (unchanged)',
      async (market) => {
        await service.getInsights('30d', HQ, market);

        const matches = scopedMatches();
        for (const filter of matches.userCounts) {
          expect(filter).not.toHaveProperty('market');
        }
        expect(matches.userGrowthFirstStage).not.toHaveProperty('$match');
        expect(matches.conversionScope).not.toHaveProperty('market');
        expect(matches.withdrawScope).toEqual({ currency: 'THB' });
        expect(matches.awaitingScope).toEqual({
          status: 'awaiting_payout_details',
          parent_withdraw_id: null,
          mycashback_voided_at: null,
        });
      },
    );

    it.each([undefined, ''])(
      'given a region lead and market %p > then the numbers cover their whole region (unchanged)',
      async (market) => {
        await service.getInsights('30d', mekongLead, market);

        expectEveryBlockNarrowedTo({ $in: ['TH', 'VN', null] });
      },
    );
  });

  /**
   * An assignment can resolve to no countries at all (for example a region
   * scope whose region record is missing). `marketScopeFilter([])` is "no
   * filter", so without a guard such an admin read every market. Like the
   * other admin services, the dashboard refuses before reading anything.
   */
  describe('empty country assignment', () => {
    const noCountries = {
      scope: { kind: 'region' as const, regionIds: ['missing-region'] },
      countrySet: [] as string[],
    };

    beforeEach(() => {
      // Same stubs as the market-filter tests, so an unguarded read resolves
      // (and fails the "refused" assertion) instead of crashing on a mock.
      cacheManager.get.mockResolvedValue({ cached: true });
      userModel.countDocuments.mockResolvedValue(0);
      myCashbackModel.countDocuments.mockResolvedValue(0);
      conversionModel.aggregate.mockResolvedValue([{}]);
      withdrawModel.aggregate.mockResolvedValue([]);
    });

    function expectNothingRead() {
      expect(userModel.countDocuments).not.toHaveBeenCalled();
      expect(userModel.aggregate).not.toHaveBeenCalled();
      expect(myCashbackModel.countDocuments).not.toHaveBeenCalled();
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
      expect(withdrawModel.aggregate).not.toHaveBeenCalled();
      expect(cacheManager.get).not.toHaveBeenCalled();
    }

    it('given an admin with no countries > then stats are refused before any data is read', async () => {
      await expect(service.getStats(noCountries)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNothingRead();
    });

    it('given an admin with no countries > then the summary is refused before any data is read', async () => {
      await expect(service.getSummary(noCountries)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expectNothingRead();
    });

    it.each([undefined, '', 'TH'])(
      'given an admin with no countries and market %p > then insights are refused before any data is read',
      async (market) => {
        await expect(
          service.getInsights('30d', noCountries, market),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expectNothingRead();
      },
    );
  });
});

describe('buildQuestCountsPipeline', () => {
  const now = new Date('2026-07-18T12:00:00.000Z');
  const from = new Date('2026-06-18T12:00:00.000Z');
  const to = new Date('2026-07-18T12:00:00.000Z');

  // Live/scheduled/ended must match the admin's deriveQuestStatus, which keys
  // purely off the start/end window (start <= now <= end === live).
  it('matches live campaigns as start<=now<=end', () => {
    const [{ $facet }] = buildQuestCountsPipeline(now, from, to);

    expect($facet.live[0].$match).toEqual({
      start_date: { $lte: now },
      end_date: { $gte: now },
    });
  });

  it('matches scheduled as start>now and ended as end<now', () => {
    const [{ $facet }] = buildQuestCountsPipeline(now, from, to);

    expect($facet.scheduled[0].$match).toEqual({ start_date: { $gt: now } });
    expect($facet.ended[0].$match).toEqual({ end_date: { $lt: now } });
  });

  it('matches window-overlap as start<=to and end>=from', () => {
    const [{ $facet }] = buildQuestCountsPipeline(now, from, to);

    expect($facet.overlapping[0].$match).toEqual({
      start_date: { $lte: to },
      end_date: { $gte: from },
    });
  });
});

describe('questCountsFromFacet', () => {
  it('reads counts from a populated facet', () => {
    expect(
      questCountsFromFacet([
        {
          total: [{ n: 11 }],
          live: [{ n: 4 }],
          scheduled: [{ n: 2 }],
          ended: [{ n: 5 }],
          overlapping: [{ n: 6 }],
        },
      ]),
    ).toEqual({
      totalQuests: 11,
      liveNow: 4,
      scheduled: 2,
      ended: 5,
      overlappingSelectedRange: 6,
    });
  });

  it('defaults every count to 0 when the facet is empty or missing buckets', () => {
    expect(questCountsFromFacet([{}])).toEqual({
      totalQuests: 0,
      liveNow: 0,
      scheduled: 0,
      ended: 0,
      overlappingSelectedRange: 0,
    });
    expect(questCountsFromFacet([])).toEqual({
      totalQuests: 0,
      liveNow: 0,
      scheduled: 0,
      ended: 0,
      overlappingSelectedRange: 0,
    });
  });
});
