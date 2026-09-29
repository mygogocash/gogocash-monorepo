import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import {
  buildInsightAlerts,
  buildInsightDataQuality,
  clickInsightsPipeline,
  conversionInsightsPipeline,
  conversionStatusCounts,
  type ConversionTotals,
  DASHBOARD_CURRENCY,
  dashboardCommercialConversionScope,
  type DashboardWithdrawAggregation,
  type DashboardWithdrawBuckets,
  favoriteInsightsPipeline,
  FINANCIAL_INCLUDED_STATUSES,
  finiteNumber,
  type InsightFacet,
  isoDate,
  normalizeWithdrawStatus,
  numericMongoField,
  offerHealthPipeline,
  pointInsightsPipeline,
  presentCatalogHealth,
  presentConversionTopOffers,
  presentCurrencyBreakdown,
  presentInsightGrowth,
  presentIntent,
  presentNetworkBreakdown,
  presentRewards,
  type RawConversionFacets,
  roundMoney,
  totalsGroup,
  userGrowthPipeline,
  withdrawQueueFromRows,
} from './dashboard-insights';
import {
  MS_DAY,
  dashboardRange,
  type DashboardRangeWindow,
} from './dashboard-range';
import {
  GROWTH_TRUTH_CACHE_KEY,
  GROWTH_TRUTH_CACHE_TTL_MS,
  GrowthTruthBlock,
  buildGrowthTruthBlock,
  distinctIdSet,
  growthTruthWindows,
} from './growth-truth';
import {
  HQ_ACCESS,
  marketScopeFilter,
  mergeMarketScope,
  type AdminCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

const KNOWN_CONVERSION_STATUSES = new Set([
  ...FINANCIAL_INCLUDED_STATUSES,
  'rejected',
  'declined',
  'cancelled',
  'reversed',
  // App-owned, unlike every other member of this set, which comes from the
  // vendor. The postback attribution guard writes it when a conversion's
  // aff_sub matches no mint we issued (see involve/postback-attribution.ts).
  // Recognised here so it does not count as an unrecognised VENDOR status —
  // that alert is `severity: high` and exists to catch feed corruption, and a
  // quarantined row is an expected condition with a non-trivial population.
  // Deliberately NOT added to FINANCIAL_INCLUDED_STATUSES: its money must stay
  // excluded from every total, which is the entire point of the sentinel.
  'quarantined',
]);

const DASHBOARD_AVAILABILITY = {
  clicks: {
    available: true,
    // First-party count of affiliate deeplink click-throughs (mint = first
    // click, each re-click appends a click_date). Orphan raw shopLink exits
    // (never minted a deeplink) are not tracked, so this is a lower bound.
    reason: 'Counted from first-party affiliate deeplink click-throughs.',
  },
  commissionHealth: {
    available: false,
    reason: 'Commission-cap health is not measured by this endpoint.',
  },
  quests: {
    available: false,
    reason: 'Quest engagement and attribution analytics are not connected.',
  },
} as const;

function emptyWithdrawBuckets(): DashboardWithdrawBuckets {
  return {
    pending: { count: 0, total: 0, oldestAt: null },
    approved: { count: 0, total: 0 },
    rejected: { count: 0, total: 0 },
  };
}

function aggregateWithdrawBuckets(
  rows: unknown[],
): DashboardWithdrawAggregation {
  const buckets = emptyWithdrawBuckets();
  let unknownCount = 0;
  let awaitingPayoutDetailsCount = 0;
  for (const raw of rows) {
    const row = raw as Record<string, unknown>;
    const stored = String(row._id ?? '')
      .trim()
      .toLowerCase();
    if (stored === 'awaiting_payout_details') {
      // Reserved identifier hold: not payable, not settled, not unknown.
      awaitingPayoutDetailsCount += finiteNumber(row.count);
      continue;
    }
    const status = normalizeWithdrawStatus(row._id);
    if (!status) {
      unknownCount += finiteNumber(row.count);
      continue;
    }
    buckets[status].count += finiteNumber(row.count);
    // Terminally rejected requests remain visible as a count, but they are not
    // money owed or paid and must not inflate the dashboard's financial total.
    if (status !== 'rejected') {
      buckets[status].total = roundMoney(
        buckets[status].total + finiteNumber(row.totalAmount),
      );
    }
    if (status === 'pending') {
      const oldestAt = isoDate(row.oldestAt);
      if (
        oldestAt &&
        (!buckets.pending.oldestAt || oldestAt < buckets.pending.oldestAt)
      ) {
        buckets.pending.oldestAt = oldestAt;
      }
    }
  }
  return { buckets, unknownCount, awaitingPayoutDetailsCount };
}

/**
 * How long the summary's all-time conversion totals are reused. 60 s keeps a
 * polling dashboard to one conversion scan per minute per market scope, while
 * the numbers stay close enough to live for an overview card.
 */
const SUMMARY_CONVERSIONS_CACHE_TTL_MS = 60 * 1000;

/** One entry per market scope: HQ (`all`) or the sorted assigned countries. */
function summaryConversionsCacheKey(countrySet: AdminCountrySet): string {
  const scope =
    countrySet === 'all' ? 'all' : [...countrySet].sort().join(',') || 'none';
  return `admin:dashboard:summary-conversions:v1:${scope}`;
}

function conversionTotals(value: unknown): ConversionTotals {
  const row = (value ?? {}) as Record<string, unknown>;
  return {
    count: finiteNumber(row.count),
    totalPayout: roundMoney(row.totalPayout),
    totalSaleAmount: roundMoney(row.totalSaleAmount),
  };
}

function percentage(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function emptyQuestMetrics() {
  return {
    totalQuests: 0,
    liveNow: 0,
    scheduled: 0,
    ended: 0,
    overlappingSelectedRange: 0,
    totalParticipantsInOverlapping: 0,
    rows: [],
    engagement: {
      enrolledInOverlapping: 0,
      activeInOverlapping: 0,
      fullCompletesInOverlapping: 0,
      pointsIssuedInOverlapping: 0,
    },
    attribution: {
      attributedConversionsInPeriod: 0,
      attributedGmvInPeriod: 0,
      attributedPayoutInPeriod: 0,
      shareOfPeriodConversionsPct: null,
    },
    funnelTotals: {
      viewed: 0,
      joined: 0,
      tasksStarted: 0,
      fullyCompleted: 0,
    },
    taskMix: { offerTasks: 0, merchantTasks: 0, conditionalTasks: 0 },
    channels: {
      questsWithFacebook: 0,
      questsWithLine: 0,
      questsWithBanner: 0,
    },
    timeline: [],
    leaderboardPreview: null,
  };
}

type QuestCountFacet = {
  total?: { n?: number }[];
  live?: { n?: number }[];
  scheduled?: { n?: number }[];
  ended?: { n?: number }[];
  overlapping?: { n?: number }[];
};

type QuestScheduleCounts = {
  totalQuests: number;
  liveNow: number;
  scheduled: number;
  ended: number;
  overlappingSelectedRange: number;
};

/**
 * Build the aggregation that counts quest campaigns by lifecycle. Live/
 * scheduled/ended mirror the admin's `deriveQuestStatus`, which keys purely
 * off the start/end window (start <= now <= end === live). "overlapping"
 * counts campaigns whose window intersects the selected KPI range.
 */
export function buildQuestCountsPipeline(now: Date, from: Date, to: Date) {
  const bucket = (match: Record<string, unknown>) => [
    { $match: match },
    { $count: 'n' },
  ];
  return [
    {
      $facet: {
        total: [{ $count: 'n' }],
        live: bucket({ start_date: { $lte: now }, end_date: { $gte: now } }),
        scheduled: bucket({ start_date: { $gt: now } }),
        ended: bucket({ end_date: { $lt: now } }),
        overlapping: bucket({
          start_date: { $lte: to },
          end_date: { $gte: from },
        }),
      },
    },
  ];
}

/** Reduce a {@link buildQuestCountsPipeline} result into flat counts. */
export function questCountsFromFacet(
  facet: QuestCountFacet[] | undefined,
): QuestScheduleCounts {
  const first = facet?.[0] ?? {};
  const read = (bucket?: { n?: number }[]): number =>
    finiteNumber(bucket?.[0]?.n);
  return {
    totalQuests: read(first.total),
    liveNow: read(first.live),
    scheduled: read(first.scheduled),
    ended: read(first.ended),
    overlappingSelectedRange: read(first.overlapping),
  };
}

type NormalizedStatisticsRow = {
  date: string;
  clicks: number;
  conversions: number;
  saleAmount: number;
  payout: number;
};

function statisticsBundle(
  rows: NormalizedStatisticsRow[],
  description: string,
) {
  return {
    categories: rows.map((row) => row.date),
    series: [
      { name: 'Clicks' as const, data: rows.map((row) => row.clicks) },
      {
        name: 'Conversions' as const,
        data: rows.map((row) => row.conversions),
      },
      {
        name: 'Sale Amount' as const,
        data: rows.map((row) => row.saleAmount),
      },
      {
        name: 'Estimated Earnings' as const,
        data: rows.map((row) => row.payout),
      },
    ],
    description,
  };
}

function bucketStatisticsRows(
  rows: NormalizedStatisticsRow[],
  keyForDate: (date: Date) => string,
): NormalizedStatisticsRow[] {
  const buckets = new Map<string, NormalizedStatisticsRow>();
  for (const row of rows) {
    const date = new Date(`${row.date}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime())) continue;
    const key = keyForDate(date);
    const bucket = buckets.get(key) ?? {
      date: key,
      clicks: 0,
      conversions: 0,
      saleAmount: 0,
      payout: 0,
    };
    bucket.clicks += row.clicks;
    bucket.conversions += row.conversions;
    bucket.saleAmount = roundMoney(bucket.saleAmount + row.saleAmount);
    bucket.payout = roundMoney(bucket.payout + row.payout);
    buckets.set(key, bucket);
  }
  return [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function isoCalendarDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function weekBucket(date: Date): string {
  const monday = new Date(date);
  monday.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return isoCalendarDate(monday);
}

function monthBucket(date: Date): string {
  return isoCalendarDate(date).slice(0, 7);
}

function quarterBucket(date: Date): string {
  return `${date.getUTCFullYear()}-Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
}

function yearBucket(date: Date): string {
  return String(date.getUTCFullYear());
}

function statisticsFromTimeSeries(
  rows: unknown[],
  range: string,
  clicksByDate: Map<string, number>,
) {
  // Union the two daily series by date: a day may have clicks but no
  // conversion (user clicked through, no purchase yet) or vice versa, so
  // neither series alone spans every category the chart must render.
  const byDate = new Map<string, NormalizedStatisticsRow>();
  const rowFor = (date: string): NormalizedStatisticsRow => {
    let row = byDate.get(date);
    if (!row) {
      row = { date, clicks: 0, conversions: 0, saleAmount: 0, payout: 0 };
      byDate.set(date, row);
    }
    return row;
  };
  for (const raw of rows) {
    const row = raw as Record<string, unknown>;
    const date = String(row._id ?? '');
    if (!date) continue;
    const target = rowFor(date);
    target.conversions = finiteNumber(row.count);
    target.saleAmount = roundMoney(row.totalSaleAmount);
    target.payout = roundMoney(row.totalPayout);
  }
  for (const [date, clicks] of clicksByDate) {
    if (!date) continue;
    rowFor(date).clicks = finiteNumber(clicks);
  }
  const normalized = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  return {
    day: statisticsBundle(
      normalized,
      `Daily conversion activity for the selected ${range} range`,
    ),
    week: statisticsBundle(
      bucketStatisticsRows(normalized, weekBucket),
      `Weekly conversion activity for the selected ${range} range`,
    ),
    month: statisticsBundle(
      bucketStatisticsRows(normalized, monthBucket),
      `Monthly conversion activity for the selected ${range} range`,
    ),
    quarter: statisticsBundle(
      bucketStatisticsRows(normalized, quarterBucket),
      `Quarterly conversion activity for the selected ${range} range`,
    ),
    year: statisticsBundle(
      bucketStatisticsRows(normalized, yearBucket),
      `Annual conversion activity for the selected ${range} range`,
    ),
  };
}

@Injectable()
export class DashboardService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(FavoriteOffer.name)
    private readonly favoriteOfferModel: Model<FavoriteOffer>,
    @InjectModel(Point.name)
    private readonly pointModel: Model<Point>,
    // AdminModule already registers CacheModule (in-process store), so this
    // resolves without module changes. Holds the growth_truth block for 10
    // minutes so the dashboard poll cannot stampede the distinct queries, and
    // the summary's conversion totals for 60 seconds.
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  private readonly logger = new Logger(DashboardService.name);

  async getStats(access: AdminGeoAccess = HQ_ACCESS) {
    const userFilter = marketScopeFilter(access.countrySet) ?? {};
    const [gogocashUsers, mycashbackUsers] = await Promise.all([
      this.userModel.countDocuments(userFilter),
      this.myCashbackModel.countDocuments(),
    ]);
    return { gogocashUsers, mycashbackUsers };
  }

  async getSummary(access: AdminGeoAccess = HQ_ACCESS) {
    const now = new Date();
    const [conversions, withdrawRows] = await Promise.all([
      this.resolveSummaryConversionTotals(access.countrySet),
      this.aggregateWithdraws(now, access.countrySet),
    ]);
    const withdrawals = aggregateWithdrawBuckets(withdrawRows);
    return {
      currency: DASHBOARD_CURRENCY,
      conversionCount: conversions.count,
      conversionTotalPayout: conversions.totalPayout,
      conversionTotalSaleAmount: conversions.totalSaleAmount,
      lastUpdated: now.toISOString(),
      withdrawByStatus: withdrawals.buckets,
    };
  }

  async getInsights(rawRange = '30d', access: AdminGeoAccess = HQ_ACCESS) {
    const now = new Date();
    // Kicked off first so the growth queries overlap the main aggregation
    // fan-out below. Always trailing-30d from now — deliberately independent
    // of the selected range, because MAU / retention definitions are fixed
    // windows the founder signs, not chart filters. Never rejects: a growth
    // failure downgrades to an absent block, not a dead dashboard.
    const growthTruthPromise = this.resolveGrowthTruth(now);
    const window = dashboardRange(rawRange, now);
    const countrySet = access.countrySet;
    const {
      gogocashUsers,
      mycashbackUsers,
      priorGogocashUsers,
      priorMycashbackUsers,
      newUsersInPeriod,
      newMycashbackReachInPeriod,
      usersMissingCreatedAt,
      usersWithFutureCreatedAt,
      userGrowthRows,
      conversionRows,
      withdrawRows,
      questFacet,
      clickFacetRows,
      offerFacetRows,
      favoriteRows,
      pointFacetRows,
    } = await this.fetchInsightSources(window, now, countrySet);

    const facets = (conversionRows[0] ?? {}) as RawConversionFacets;
    const userGrowthFacet = (userGrowthRows[0] ?? {}) as InsightFacet;
    const clickFacet = (clickFacetRows[0] ?? {}) as InsightFacet;
    const offerFacet = (offerFacetRows[0] ?? {}) as InsightFacet;
    const pointFacet = (pointFacetRows[0] ?? {}) as InsightFacet;
    const clicksByDate = new Map<string, number>();
    for (const raw of clickFacet.timeSeries ?? []) {
      const row = raw as Record<string, unknown>;
      const date = String(row._id ?? '');
      if (date) clicksByDate.set(date, finiteNumber(row.clicks));
    }
    const clickSummary = (clickFacet.summary?.[0] ?? {}) as Record<
      string,
      unknown
    >;
    const current = conversionTotals(facets.currentTotals?.[0]);
    const prior = window.prior
      ? conversionTotals(facets.priorTotals?.[0])
      : null;
    const withdrawAggregation = aggregateWithdrawBuckets(withdrawRows);
    const withdrawQueue = withdrawQueueFromRows(withdrawRows);
    const buckets = withdrawAggregation.buckets;
    const decided = buckets.approved.count + buckets.rejected.count;
    const payoutRatio =
      current.totalSaleAmount > 0
        ? Math.round(
            (current.totalPayout / current.totalSaleAmount) * 100_000,
          ) / 100_000
        : null;

    const conversionsByStatus = conversionStatusCounts(facets);

    const approvedConversionCount =
      finiteNumber(conversionsByStatus.approved) +
      finiteNumber(conversionsByStatus.paid);
    const pendingConversionCount = finiteNumber(conversionsByStatus.pending);
    const rejectedConversionCount = [
      'rejected',
      'declined',
      'cancelled',
      'reversed',
    ].reduce(
      (total, status) => total + finiteNumber(conversionsByStatus[status]),
      0,
    );
    const conversionQuality = (facets.dataQuality?.[0] ?? {}) as Record<
      string,
      unknown
    >;
    const attributedCount = finiteNumber(conversionQuality.attributedCount);
    const latestConversionAt = isoDate(conversionQuality.latestConversionAt);
    const latestClickAt = isoDate(clickSummary.latestClickAt);

    const currencyBreakdown = presentCurrencyBreakdown(facets);
    const growth = presentInsightGrowth(
      newUsersInPeriod,
      newMycashbackReachInPeriod,
      userGrowthFacet,
    );
    const catalogHealth = presentCatalogHealth(offerFacet);
    const rewards = presentRewards(pointFacet);
    const intent = presentIntent(
      clickFacet,
      clickSummary,
      latestClickAt,
      favoriteRows,
    );
    const topOffers = presentConversionTopOffers(facets);
    const networkBreakdown = presentNetworkBreakdown(facets);

    const unknownConversionCount = Object.entries(conversionsByStatus).reduce(
      (total, [status, count]) =>
        KNOWN_CONVERSION_STATUSES.has(status) ? total : total + count,
      0,
    );
    const alerts = buildInsightAlerts({
      now,
      window,
      current,
      prior,
      buckets,
      withdrawAggregation,
      withdrawQueue,
      unknownConversionCount,
      catalogHealth,
      latestConversionAt,
      latestClickAt,
    });

    const attributionCoveragePct = percentage(attributedCount, current.count);
    const dataQuality = buildInsightDataQuality({
      attributedCount,
      attributionCoveragePct,
      unknownConversionCount,
      withdrawAggregation,
      usersMissingCreatedAt,
      usersWithFutureCreatedAt,
      latestConversionAt,
      latestClickAt,
    });

    return {
      lastUpdated: now.toISOString(),
      range: window.range,
      currency: DASHBOARD_CURRENCY,
      availability: DASHBOARD_AVAILABILITY,
      period: {
        from: window.current.from.toISOString(),
        to: window.current.to.toISOString(),
      },
      kpis: {
        current: {
          gogocashUsers,
          mycashbackUsers,
          conversionCount: current.count,
          conversionTotalPayout: current.totalPayout,
          conversionTotalSaleAmount: current.totalSaleAmount,
        },
        prior:
          prior == null
            ? null
            : {
                gogocashUsers: priorGogocashUsers ?? 0,
                mycashbackUsers: priorMycashbackUsers ?? 0,
                conversionCount: prior.count,
                conversionTotalPayout: prior.totalPayout,
                conversionTotalSaleAmount: prior.totalSaleAmount,
              },
        newUsersInPeriod,
      },
      withdrawByStatus: buckets,
      withdrawMetrics: {
        approvalRatePct:
          decided > 0
            ? Math.round((buckets.approved.count / decided) * 1000) / 10
            : null,
        pendingOver48hCount: withdrawQueue.pendingAgeBuckets.over48h,
        rejectedSharePct:
          decided > 0
            ? Math.round((buckets.rejected.count / decided) * 1000) / 10
            : null,
      },
      growth,
      conversionHealth: {
        approvedRatePct: percentage(approvedConversionCount, current.count),
        pendingRatePct: percentage(pendingConversionCount, current.count),
        rejectedRatePct: percentage(rejectedConversionCount, current.count),
        latestConversionAt,
        attributedConversions: attributedCount,
        attributionCoveragePct,
      },
      currencyBreakdown,
      intent,
      rewards,
      catalogHealth,
      withdrawQueue,
      dataQuality,
      conversionsByStatus,
      payoutRatio,
      topOffers,
      networkBreakdown,
      commissionHealth: {
        missingAdminCap: 0,
        missingPartnerCap: 0,
        adminOverPartner: 0,
      },
      alerts,
      insightSummary:
        current.count > 0 || buckets.pending.count > 0
          ? `${current.count} conversion(s) in the selected period; ${buckets.pending.count} withdrawal(s) pending review.`
          : 'No conversion or withdrawal activity was found for the selected period.',
      statistics: statisticsFromTimeSeries(
        facets.timeSeries ?? [],
        window.range,
        clicksByDate,
      ),
      // Live/scheduled/ended/overlap counts are real (derived from campaign
      // schedules). Engagement/attribution/funnel stay zero and availability.
      // quests stays unavailable until those analytics are actually wired.
      quests: {
        ...emptyQuestMetrics(),
        ...questCountsFromFacet(questFacet as never),
      },
      // ADDITIVE optional block — the admin decoder tolerates additive blocks
      // and absence. `undefined` disappears at JSON serialization, so a
      // failed computation omits the key from the wire response entirely.
      // Definitions are proposed, founder sign-off pending (see
      // ./growth-truth.ts for the full definition text and caveats).
      growth_truth: await growthTruthPromise,
    };
  }

  /**
   * The getInsights fan-out: every independent read runs in one Promise.all,
   * in the same order and with the same filters as before the split.
   */
  private async fetchInsightSources(
    window: DashboardRangeWindow,
    now: Date,
    countrySet: AdminCountrySet,
  ) {
    const userMarket = marketScopeFilter(countrySet);
    const priorUserFilter = window.prior
      ? mergeMarketScope({ createdAt: { $lte: window.prior.to } }, countrySet)
      : null;
    const periodUserFilter = mergeMarketScope(
      {
        createdAt: { $gte: window.current.from, $lte: window.current.to },
      },
      countrySet,
    );
    const missingCreatedAtFilter = mergeMarketScope(
      {
        $or: [{ createdAt: { $exists: false } }, { createdAt: null }],
      },
      countrySet,
    );

    const [
      gogocashUsers,
      mycashbackUsers,
      priorGogocashUsers,
      priorMycashbackUsers,
      newUsersInPeriod,
      newMycashbackReachInPeriod,
      usersMissingCreatedAt,
      usersWithFutureCreatedAt,
      userGrowthRows,
      conversionRows,
      withdrawRows,
      questFacet,
      clickFacetRows,
      offerFacetRows,
      favoriteRows,
      pointFacetRows,
    ] = await Promise.all([
      this.userModel.countDocuments(mergeMarketScope({}, countrySet)),
      this.myCashbackModel.countDocuments({}),
      priorUserFilter
        ? this.userModel.countDocuments(priorUserFilter)
        : Promise.resolve<number | null>(null),
      window.prior
        ? this.myCashbackModel.countDocuments({
            createdAt: { $lte: window.prior.to },
          })
        : Promise.resolve<number | null>(null),
      this.userModel.countDocuments(periodUserFilter),
      this.myCashbackModel.countDocuments({
        createdAt: { $gte: window.current.from, $lte: window.current.to },
      }),
      this.userModel.countDocuments(missingCreatedAtFilter),
      this.userModel.countDocuments(
        mergeMarketScope({ createdAt: { $gt: now } }, countrySet),
      ),
      this.userModel.aggregate(userGrowthPipeline(window, userMarket)),
      this.conversionModel.aggregate(
        conversionInsightsPipeline(window, countrySet),
      ),
      this.aggregateWithdraws(now, countrySet),
      this.questModel.aggregate(
        buildQuestCountsPipeline(now, window.current.from, window.current.to),
      ),
      this.deeplinkModel.aggregate(clickInsightsPipeline(window)),
      this.offerModel.aggregate(offerHealthPipeline()),
      this.favoriteOfferModel.aggregate(favoriteInsightsPipeline(window)),
      this.pointModel.aggregate(pointInsightsPipeline(window)),
    ]);
    return {
      gogocashUsers,
      mycashbackUsers,
      priorGogocashUsers,
      priorMycashbackUsers,
      newUsersInPeriod,
      newMycashbackReachInPeriod,
      usersMissingCreatedAt,
      usersWithFutureCreatedAt,
      userGrowthRows,
      conversionRows,
      withdrawRows,
      questFacet,
      clickFacetRows,
      offerFacetRows,
      favoriteRows,
      pointFacetRows,
    };
  }

  /**
   * All-time conversion totals for the summary cards, cached in-process for
   * SUMMARY_CONVERSIONS_CACHE_TTL_MS (60 s) per market scope. The aggregation
   * scans every commercial conversion, and the summary is loaded and polled on
   * every dashboard view, so without the cache each view repeats that scan.
   *
   * Staleness: the three conversion totals can lag by up to 60 s. Withdrawal
   * buckets and `lastUpdated` are still computed on every call, because ops act
   * on the pending queue. The key carries the caller's country set, so a market
   * admin never reads another market's totals. Cache faults are treated as
   * misses, as in `resolveGrowthTruth`.
   */
  private async resolveSummaryConversionTotals(
    countrySet: AdminCountrySet,
  ): Promise<ConversionTotals> {
    const key = summaryConversionsCacheKey(countrySet);
    try {
      const cached = await this.cacheManager.get<ConversionTotals>(key);
      if (cached) return cached;
    } catch (error) {
      this.logger.warn(
        `summary conversion cache read failed; recomputing: ${String(error)}`,
      );
    }
    const rows = await this.conversionModel.aggregate([
      dashboardCommercialConversionScope(undefined, countrySet),
      totalsGroup(),
    ]);
    const totals = conversionTotals(rows[0]);
    try {
      await this.cacheManager.set(
        key,
        totals,
        SUMMARY_CONVERSIONS_CACHE_TTL_MS,
      );
    } catch (error) {
      this.logger.warn(
        `summary conversion cache write failed; totals still served: ${String(error)}`,
      );
    }
    return totals;
  }

  /**
   * Returns the growth_truth block, cached in-process for 10 minutes so the
   * dashboard poll cannot stampede the distinct queries. Cache faults are
   * treated as misses; computation faults omit the block (never fabricate,
   * never fail the dashboard for an additive metric).
   */
  private async resolveGrowthTruth(
    now: Date,
  ): Promise<GrowthTruthBlock | undefined> {
    try {
      const cached = await this.cacheManager.get<GrowthTruthBlock>(
        GROWTH_TRUTH_CACHE_KEY,
      );
      if (cached) return cached;
    } catch (error) {
      this.logger.warn(
        `growth_truth cache read failed; recomputing: ${String(error)}`,
      );
    }
    try {
      const block = await this.computeGrowthTruth(now);
      try {
        await this.cacheManager.set(
          GROWTH_TRUTH_CACHE_KEY,
          block,
          GROWTH_TRUTH_CACHE_TTL_MS,
        );
      } catch (error) {
        this.logger.warn(
          `growth_truth cache write failed; block still served: ${String(error)}`,
        );
      }
      return block;
    } catch (error) {
      this.logger.warn(
        `growth_truth computation failed; omitting block: ${String(error)}`,
      );
      return undefined;
    }
  }

  private async computeGrowthTruth(now: Date): Promise<GrowthTruthBlock> {
    const windows = growthTruthWindows(now);
    const [
      registeredUsers,
      cohortUserIds,
      activeGroups30d,
      shopperGroups30d,
      activeGroups7d,
    ] = await Promise.all([
      // registered_users: the schema's only disable/delete flag is `disabled`.
      this.userModel.countDocuments({ disabled: { $ne: true } }),
      // D30 cohort: users created 30-37 days ago (7-day cohort), by _id.
      this.userModel.distinct('_id', {
        createdAt: { $gte: windows.d30Cohort.from, $lt: windows.d30Cohort.to },
      }),
      this.distinctActiveUserIdGroups(windows.trailing30d),
      this.distinctMonthlyShopperIdGroups(windows.trailing30d),
      this.distinctActiveUserIdGroups(windows.last7d),
    ]);
    return buildGrowthTruthBlock({
      now,
      windows,
      registeredUsers,
      cohortUserIds: cohortUserIds.map(String),
      activeUserIds30d: distinctIdSet(activeGroups30d),
      monthlyShopperIds30d: distinctIdSet(shopperGroups30d),
      activeUserIds7d: distinctIdSet(activeGroups7d),
    });
  }

  /**
   * MAU / retention activity basis: one distinct-user list per consulted
   * collection (deeplinks, conversions, points, withdraws — exactly the
   * `activity_basis.collections` the block reports). Conversions filter on
   * the indexed `datetime_conversion_1`; the other collections are small and
   * already scanned wholesale by the existing insights aggregations.
   */
  private distinctActiveUserIdGroups(window: {
    from: Date;
    to: Date;
  }): Promise<unknown[][]> {
    const createdInWindow = {
      createdAt: { $gte: window.from, $lte: window.to },
    };
    return Promise.all([
      // Proposed text said `createdAt` only; a click on a previously minted
      // link also counts so MAU is a structural superset of monthly_shoppers.
      // Flagged for founder sign-off in ./growth-truth.ts.
      this.deeplinkModel.distinct('user_id', {
        $or: [
          createdInWindow,
          {
            click_date: { $elemMatch: { $gte: window.from, $lte: window.to } },
          },
        ],
      }),
      // Any attributed conversion is activity — quest payouts included.
      this.conversionModel.distinct('user_id', {
        datetime_conversion: { $gte: window.from, $lte: window.to },
        user_id: { $type: 'objectId' },
      }),
      this.pointModel.distinct('user_id', createdInWindow),
      this.withdrawModel.distinct('user_id', createdInWindow),
    ]);
  }

  /**
   * monthly_shoppers basis: a deeplink click OR an attributed conversion in
   * the window (the growth plan's own definition). Conversions use the
   * dashboard's commercial scope — a quest synthetic reward is activity for
   * MAU but is not shopping.
   */
  private distinctMonthlyShopperIdGroups(window: {
    from: Date;
    to: Date;
  }): Promise<unknown[][]> {
    return Promise.all([
      this.deeplinkModel.distinct('user_id', {
        click_date: { $elemMatch: { $gte: window.from, $lte: window.to } },
      }),
      this.conversionModel.distinct('user_id', {
        datetime_conversion: { $gte: window.from, $lte: window.to },
        user_id: { $type: 'objectId' },
        quest_synthetic_reward: { $ne: true },
        offer_name: { $ne: 'reward_conversion_quest' },
      }),
    ]);
  }

  private aggregateWithdraws(
    now = new Date(),
    countrySet: AdminCountrySet = 'all',
  ) {
    const oneDayAgo = new Date(now.getTime() - MS_DAY);
    const twoDaysAgo = new Date(now.getTime() - 2 * MS_DAY);
    return this.withdrawModel.aggregate([
      {
        $match: mergeMarketScope({ currency: DASHBOARD_CURRENCY }, countrySet),
      },
      {
        $group: {
          _id: { $toLower: { $ifNull: ['$status', 'unknown'] } },
          count: { $sum: 1 },
          totalAmount: { $sum: numericMongoField('$amount_total') },
          netAmount: { $sum: numericMongoField('$amount_net') },
          feeAmount: {
            $sum: {
              $cond: [
                {
                  $gt: [
                    {
                      $subtract: [
                        numericMongoField('$amount_total'),
                        numericMongoField('$amount_net'),
                      ],
                    },
                    0,
                  ],
                },
                {
                  $subtract: [
                    numericMongoField('$amount_total'),
                    numericMongoField('$amount_net'),
                  ],
                },
                0,
              ],
            },
          },
          oldestAt: { $min: '$createdAt' },
          newestAt: { $max: '$createdAt' },
          pendingUnder24h: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $eq: [
                        {
                          $toLower: { $ifNull: ['$status', 'unknown'] },
                        },
                        'pending',
                      ],
                    },
                    { $gte: ['$createdAt', oneDayAgo] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          pending24To48h: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $eq: [
                        {
                          $toLower: { $ifNull: ['$status', 'unknown'] },
                        },
                        'pending',
                      ],
                    },
                    { $gte: ['$createdAt', twoDaysAgo] },
                    { $lt: ['$createdAt', oneDayAgo] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          pendingOver48h: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $eq: [
                        {
                          $toLower: { $ifNull: ['$status', 'unknown'] },
                        },
                        'pending',
                      ],
                    },
                    { $lt: ['$createdAt', twoDaysAgo] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);
  }
}
