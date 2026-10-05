import type { PipelineStage } from 'mongoose';
import { resolvePublicOfferLogo } from 'src/offer/offer-logo.util';
import {
  BANGKOK_TIMEZONE,
  MS_DAY,
  type DashboardRangeWindow,
} from './dashboard-range';
import {
  mergeMarketScope,
  marketScopeFilter,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';

/**
 * Pure building blocks for DashboardService.getInsights: the aggregation
 * pipelines it runs and the functions that present their results. Nothing here
 * touches a model or the cache; the service owns fetching and caching.
 */

type DashboardBucket = {
  count: number;
  total: number;
  oldestAt?: string | null;
};

export type DashboardWithdrawBuckets = {
  pending: DashboardBucket & { oldestAt: string | null };
  approved: DashboardBucket;
  rejected: DashboardBucket;
};

export type DashboardWithdrawAggregation = {
  buckets: DashboardWithdrawBuckets;
  unknownCount: number;
  awaitingPayoutDetailsCount: number;
};

export type ConversionTotals = {
  count: number;
  totalPayout: number;
  totalSaleAmount: number;
};

export type RawConversionFacets = {
  currentTotals?: unknown[];
  priorTotals?: unknown[];
  byStatus?: unknown[];
  currencyBreakdown?: unknown[];
  dataQuality?: unknown[];
  topOffers?: unknown[];
  networkBreakdown?: unknown[];
  timeSeries?: unknown[];
};

type DashboardAlertRow = {
  id: string;
  category: 'commercial' | 'withdrawals' | 'catalog' | 'data-quality';
  severity: 'low' | 'medium' | 'high';
  title: string;
  body: string;
  href: string;
  metric: string;
  evidence?: string;
  deltaPct?: number;
};

export const DASHBOARD_CURRENCY = 'THB' as const;

export const FINANCIAL_INCLUDED_STATUSES = [
  'approved',
  'pending',
  'paid',
] as const;

/**
 * `ACTIVE_OFFER_FILTER` as an aggregation expression (#1835).
 *
 * The sibling accumulators in the offer `health` group gate on `disabled` alone
 * — a looser population than the one that can actually mint. That is fine for
 * media gaps, which are a presentation concern, but the merchant-authority
 * count below is compared against the mint's own behaviour, so it has to be
 * measured over exactly the offers the mint will accept. Keep this in step with
 * `src/offer/active-offer-filter.ts`; the two are the same rule in two dialects
 * and nothing but this comment forces them to agree.
 *
 * Absent fields resolve the same way the query form does: a missing `status`
 * yields `null`, which is not in the excluded list, so a legacy row with no
 * status stays active.
 */
const ACTIVE_OFFER_MATCH_EXPR = {
  $and: [
    { $ne: ['$disabled', true] },
    { $not: [{ $in: ['$status', ['pending_review', 'rejected']] }] },
    { $ne: ['$partner_availability', 'unavailable'] },
    { $ne: ['$cashback_allowed', false] },
  ],
};

/**
 * True when an offer has no usable reviewed merchant domain (#1835).
 *
 * "Usable" here is the MINT's rule, not the backfill tool's. `merchant_domains`
 * has two validators in this repo and they answer different questions:
 *
 *   - `reviewedMerchantAuthorities` (affiliate-tracking.service.ts) decides
 *     whether the mint has an authority to route against. Loose: any non-blank
 *     string survives the container check.
 *   - `normalizedHostname` (merchant-domain-authority-backfill.ts) decides what
 *     is safe to WRITE. Stricter — it also rejects IPs and anything `tldts`
 *     cannot resolve to a registrable domain.
 *
 * This count answers the first question, because an operator reading it wants
 * to know how many offers the mint currently treats as unconfigured. An entry
 * that is present but malformed is therefore NOT counted here; it already
 * raises the `discarded` warn on the mint path, which is a different signal
 * with a different fix.
 *
 * `$and` in the aggregation language is not specified to short-circuit, so the
 * length check re-guards the type rather than relying on the clause before it.
 */
const UNREVIEWED_MERCHANT_DOMAINS_EXPR = {
  $eq: [
    {
      $size: {
        $filter: {
          input: {
            $cond: [{ $isArray: '$merchant_domains' }, '$merchant_domains', []],
          },
          as: 'domain',
          cond: {
            $gt: [
              {
                $strLenCP: {
                  $trim: {
                    input: {
                      $cond: [
                        { $eq: [{ $type: '$$domain' }, 'string'] },
                        '$$domain',
                        '',
                      ],
                    },
                  },
                },
              },
              0,
            ],
          },
        },
      },
    },
    0,
  ],
};

export function finiteNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function roundMoney(value: unknown): number {
  return Math.round(finiteNumber(value) * 100) / 100;
}

export function isoDate(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function normalizeWithdrawStatus(
  status: unknown,
): keyof DashboardWithdrawBuckets | null {
  const normalized = String(status ?? '')
    .trim()
    .toLowerCase();
  if (normalized === 'pending') return 'pending';
  if (
    normalized === 'approved' ||
    normalized === 'completed' ||
    normalized === 'paid'
  ) {
    return 'approved';
  }
  if (
    normalized === 'rejected' ||
    // #3113: a returned bank transfer released its reservation like a reject;
    // it is neither owed nor paid.
    normalized === 'returned' ||
    normalized === 'declined' ||
    normalized === 'cancelled'
  ) {
    return 'rejected';
  }
  return null;
}

export function withdrawQueueFromRows(rows: unknown[]) {
  const pending = rows.find(
    (raw) =>
      normalizeWithdrawStatus((raw as Record<string, unknown>)._id) ===
      'pending',
  ) as Record<string, unknown> | undefined;
  const approvedRows = rows.filter(
    (raw) =>
      normalizeWithdrawStatus((raw as Record<string, unknown>)._id) ===
      'approved',
  ) as Record<string, unknown>[];
  return {
    pendingAgeBuckets: {
      under24h: finiteNumber(pending?.pendingUnder24h),
      from24To48h: finiteNumber(pending?.pending24To48h),
      over48h: finiteNumber(pending?.pendingOver48h),
    },
    oldestPendingAt: isoDate(pending?.oldestAt),
    pendingGross: roundMoney(pending?.totalAmount),
    pendingNet: roundMoney(pending?.netAmount),
    approvedGross: roundMoney(
      approvedRows.reduce(
        (total, row) => total + finiteNumber(row.totalAmount),
        0,
      ),
    ),
    approvedNet: roundMoney(
      approvedRows.reduce(
        (total, row) => total + finiteNumber(row.netAmount),
        0,
      ),
    ),
    feesCollected: roundMoney(
      approvedRows.reduce(
        (total, row) => total + finiteNumber(row.feeAmount),
        0,
      ),
    ),
  };
}

export function numericMongoField(field: string) {
  return {
    $convert: {
      input: field,
      to: 'double',
      onError: 0,
      onNull: 0,
    },
  };
}

function conversionMatch(window: { from: Date; to: Date }) {
  return {
    $match: {
      datetime_conversion: { $gte: window.from, $lte: window.to },
    },
  };
}

export function dashboardCommercialConversionScope(
  window?: { from: Date; to: Date },
  countrySet: AdminCountrySet = 'all',
) {
  return {
    $match: mergeMarketScope(
      {
        quest_synthetic_reward: { $ne: true },
        // The legacy admin reward writer pre-dates the explicit marker. Keep its
        // stable reserved identity out of commercial analytics as well.
        offer_name: { $ne: 'reward_conversion_quest' },
        ...(window
          ? {
              datetime_conversion: { $gte: window.from, $lte: window.to },
            }
          : {}),
      },
      countrySet,
    ),
  };
}

function normalizedMongoString(field: string, casing: 'lower' | 'upper') {
  // Trimmed as well as cased: a padded legacy value ('  PAID  ', ' thb ') would
  // otherwise fail every $in below and drop its money out of the totals. Mirrors
  // the JS canonicalisers, which all trim before comparing.
  const value = {
    $trim: {
      input: {
        $convert: {
          input: field,
          to: 'string',
          onError: '',
          onNull: '',
        },
      },
    },
  };
  return casing === 'lower' ? { $toLower: value } : { $toUpper: value };
}

/**
 * Mongo expression folding a stored `conversion_status` to its canonical form:
 * lowercased, `paid -> approved`, missing -> `unknown`.
 *
 * Used as the `byStatus` group key so a legacy `paid` row is counted as
 * approved rather than minting a separate bucket the dashboard has to
 * remember to add in everywhere.
 */
function canonicalConversionStatusExpr() {
  return {
    $let: {
      vars: {
        // Mirrors canonicalConversionStatus: TRIM then lowercase. Without
        // $trim a padded '  PAID  ' lowers to '  paid  ', misses the fold and
        // mints its own bucket — the exact split this expression removes.
        lowered: {
          $toLower: {
            $trim: { input: { $ifNull: ['$conversion_status', 'unknown'] } },
          },
        },
      },
      in: {
        $cond: [{ $eq: ['$$lowered', 'paid'] }, 'approved', '$$lowered'],
      },
    },
  };
}

function financiallyEligibleAmount(field: string) {
  return {
    $cond: [
      {
        $and: [
          {
            $eq: [
              normalizedMongoString('$currency', 'upper'),
              DASHBOARD_CURRENCY,
            ],
          },
          {
            $in: [
              normalizedMongoString('$conversion_status', 'lower'),
              FINANCIAL_INCLUDED_STATUSES,
            ],
          },
        ],
      },
      numericMongoField(field),
      0,
    ],
  };
}

function nativeFinanciallyEligibleAmount(field: string) {
  return {
    $cond: [
      {
        $in: [
          normalizedMongoString('$conversion_status', 'lower'),
          FINANCIAL_INCLUDED_STATUSES,
        ],
      },
      numericMongoField(field),
      0,
    ],
  };
}

function normalizeBreakdownLabel(value: unknown, fallback: string): string {
  const text = String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  return text || fallback;
}

export function totalsGroup() {
  return {
    $group: {
      _id: null,
      // Counts cover every commercial conversion currency and status. Money is
      // fail-closed to eligible THB rows in financiallyEligibleAmount().
      count: { $sum: 1 },
      totalPayout: { $sum: financiallyEligibleAmount('$payout') },
      totalSaleAmount: {
        $sum: financiallyEligibleAmount('$sale_amount'),
      },
    },
  };
}

function networkName(networkId: string): string {
  switch (networkId) {
    case 'involve':
      return 'Involve Asia';
    case 'optimise':
      return 'Optimise';
    case 'accesstrade':
      return 'AccessTrade';
    default:
      return networkId || 'Unknown';
  }
}

// ─── Query building ─────────────────────────────────────────────────────────
// Each builder returns the exact pipeline getInsights runs.

export function userGrowthPipeline(
  window: DashboardRangeWindow,
  userMarket: ReturnType<typeof marketScopeFilter>,
): PipelineStage[] {
  return [
    ...(userMarket ? [{ $match: userMarket }] : []),
    {
      $project: {
        createdAt: 1,
        provider: 1,
        country: 1,
      },
    },
    {
      $facet: {
        timeSeries: [
          {
            $match: {
              createdAt: {
                $gte: window.current.from,
                $lte: window.current.to,
              },
            },
          },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$createdAt',
                  timezone: BANGKOK_TIMEZONE,
                },
              },
              users: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ],
        providers: [
          {
            $group: {
              _id: {
                $toLower: {
                  $convert: {
                    input: '$provider',
                    to: 'string',
                    onError: '',
                    onNull: '',
                  },
                },
              },
              users: { $sum: 1 },
            },
          },
          { $sort: { users: -1, _id: 1 } },
          { $limit: 8 },
        ],
        countries: [
          {
            $group: {
              _id: {
                $convert: {
                  input: '$country',
                  to: 'string',
                  onError: '',
                  onNull: '',
                },
              },
              users: { $sum: 1 },
            },
          },
          { $sort: { users: -1, _id: 1 } },
          { $limit: 8 },
        ],
      },
    },
  ];
}

export function conversionInsightsPipeline(
  window: DashboardRangeWindow,
  countrySet: AdminCountrySet,
): PipelineStage[] {
  const earliestConversionBoundary = window.prior?.from ?? window.current.from;
  const priorTotals = window.prior
    ? [conversionMatch(window.prior), totalsGroup()]
    : [{ $match: { $expr: { $eq: [1, 0] } } }, totalsGroup()];
  return [
    dashboardCommercialConversionScope(
      {
        from: earliestConversionBoundary,
        to: window.current.to,
      },
      countrySet,
    ),
    {
      // Keep the all-history facet bounded to fields its reduced outputs
      // actually need. In particular, raw provider payloads never enter it.
      $project: {
        _id: 1,
        datetime_conversion: 1,
        conversion_status: 1,
        currency: 1,
        payout: 1,
        sale_amount: 1,
        offer_id: 1,
        offer_name: 1,
        merchant_id: 1,
        source: 1,
        provider_account: 1,
        network_account: 1,
        user_id: 1,
      },
    },
    {
      $facet: {
        currentTotals: [conversionMatch(window.current), totalsGroup()],
        priorTotals,
        byStatus: [
          conversionMatch(window.current),
          {
            $group: {
              _id: canonicalConversionStatusExpr(),
              count: { $sum: 1 },
            },
          },
        ],
        currencyBreakdown: [
          conversionMatch(window.current),
          {
            $group: {
              _id: normalizedMongoString('$currency', 'upper'),
              conversions: { $sum: 1 },
              gmv: {
                $sum: nativeFinanciallyEligibleAmount('$sale_amount'),
              },
              payout: {
                $sum: nativeFinanciallyEligibleAmount('$payout'),
              },
            },
          },
          { $sort: { conversions: -1, _id: 1 } },
        ],
        dataQuality: [
          conversionMatch(window.current),
          {
            $group: {
              _id: null,
              latestConversionAt: { $max: '$datetime_conversion' },
              attributedCount: {
                $sum: {
                  $cond: [{ $eq: [{ $type: '$user_id' }, 'objectId'] }, 1, 0],
                },
              },
            },
          },
        ],
        topOffers: [
          conversionMatch(window.current),
          {
            $group: {
              _id: {
                networkId: {
                  $toLower: { $ifNull: ['$source', 'involve'] },
                },
                providerAccount: {
                  $ifNull: [
                    '$provider_account',
                    { $ifNull: ['$network_account', 'default'] },
                  ],
                },
                offerId: '$offer_id',
              },
              latest: {
                $top: {
                  sortBy: { datetime_conversion: -1, _id: -1 },
                  output: {
                    offerName: '$offer_name',
                    merchantId: '$merchant_id',
                  },
                },
              },
              conversions: { $sum: 1 },
              gmv: {
                $sum: financiallyEligibleAmount('$sale_amount'),
              },
              payout: { $sum: financiallyEligibleAmount('$payout') },
            },
          },
          {
            $sort: {
              conversions: -1,
              '_id.networkId': 1,
              '_id.providerAccount': 1,
              '_id.offerId': 1,
            },
          },
          { $limit: 8 },
        ],
        networkBreakdown: [
          conversionMatch(window.current),
          {
            $group: {
              _id: {
                $toLower: { $ifNull: ['$source', 'involve'] },
              },
              offerIds: {
                $addToSet: {
                  offerId: '$offer_id',
                  providerAccount: {
                    $ifNull: [
                      '$provider_account',
                      { $ifNull: ['$network_account', 'default'] },
                    ],
                  },
                },
              },
              conversions: { $sum: 1 },
              gmv: {
                $sum: financiallyEligibleAmount('$sale_amount'),
              },
              payout: { $sum: financiallyEligibleAmount('$payout') },
            },
          },
          { $sort: { conversions: -1, _id: 1 } },
        ],
        timeSeries: [
          conversionMatch(window.current),
          {
            $group: {
              _id: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$datetime_conversion',
                  timezone: BANGKOK_TIMEZONE,
                },
              },
              count: { $sum: 1 },
              totalPayout: {
                $sum: financiallyEligibleAmount('$payout'),
              },
              totalSaleAmount: {
                $sum: financiallyEligibleAmount('$sale_amount'),
              },
            },
          },
          { $sort: { _id: 1 } },
        ],
      },
    },
  ];
}

/**
 * First-party clicks: one click_date entry per affiliate deeplink
 * click-through. Narrow to deeplinks with an in-window click BEFORE the
 * $unwind so we never explode every historical click of every link, then
 * bucket by Asia/Bangkok calendar day to align with the conversion series.
 */
export function clickInsightsPipeline(
  window: DashboardRangeWindow,
): PipelineStage[] {
  return [
    {
      $match: {
        click_date: {
          $elemMatch: {
            $gte: window.current.from,
            $lte: window.current.to,
          },
        },
      },
    },
    {
      $project: {
        click_date: 1,
        offer_id: 1,
        merchant_id: 1,
        source: 1,
        user_id: 1,
      },
    },
    { $unwind: '$click_date' },
    {
      $match: {
        click_date: { $gte: window.current.from, $lte: window.current.to },
      },
    },
    {
      $facet: {
        timeSeries: [
          {
            $group: {
              _id: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$click_date',
                  timezone: BANGKOK_TIMEZONE,
                },
              },
              clicks: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ],
        summary: [
          {
            $group: {
              _id: null,
              clicks: { $sum: 1 },
              uniqueUsers: { $addToSet: '$user_id' },
              latestClickAt: { $max: '$click_date' },
            },
          },
          {
            $project: {
              _id: 0,
              clicks: 1,
              uniqueUsers: { $size: '$uniqueUsers' },
              latestClickAt: 1,
            },
          },
        ],
        topOffers: [
          {
            $group: {
              _id: {
                source: {
                  $toLower: { $ifNull: ['$source', 'involve'] },
                },
                offerId: '$offer_id',
                merchantId: '$merchant_id',
              },
              clicks: { $sum: 1 },
            },
          },
          { $sort: { clicks: -1, '_id.offerId': 1 } },
          { $limit: 8 },
          {
            $lookup: {
              from: 'offers',
              let: {
                source: '$_id.source',
                offerId: '$_id.offerId',
              },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        {
                          $eq: [
                            {
                              $toLower: {
                                $ifNull: ['$source', 'involve'],
                              },
                            },
                            '$$source',
                          ],
                        },
                        { $eq: ['$offer_id', '$$offerId'] },
                      ],
                    },
                  },
                },
                {
                  $project: {
                    _id: 0,
                    offerName: {
                      $ifNull: ['$offer_name_display', '$offer_name'],
                    },
                  },
                },
                { $limit: 1 },
              ],
              as: 'offer',
            },
          },
          {
            $project: {
              _id: 1,
              clicks: 1,
              offerName: {
                $ifNull: [
                  { $arrayElemAt: ['$offer.offerName', 0] },
                  'Unknown offer',
                ],
              },
            },
          },
        ],
      },
    },
  ];
}

export function offerHealthPipeline(): PipelineStage[] {
  return [
    {
      $facet: {
        health: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              live: {
                $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
              },
              disabled: {
                $sum: { $cond: [{ $eq: ['$disabled', true] }, 1, 0] },
              },
              missingBanner: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $ne: ['$disabled', true] },
                        {
                          $eq: [{ $strLenCP: { $ifNull: ['$banner', ''] } }, 0],
                        },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              missingTrackingLink: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $ne: ['$disabled', true] },
                        {
                          $eq: [
                            {
                              $strLenCP: {
                                $ifNull: ['$tracking_link', ''],
                              },
                            },
                            0,
                          ],
                        },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              missingCommission: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $ne: ['$disabled', true] },
                        {
                          $not: [
                            {
                              $in: [
                                { $type: '$commission_store' },
                                ['double', 'int', 'long', 'decimal'],
                              ],
                            },
                          ],
                        },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              // #1835 numerator and denominator, deliberately adjacent and
              // deliberately sharing one predicate. Reported as a pair so
              // the surface can print "187 of 187" from two measured
              // numbers rather than one number beside a hardcoded total —
              // which is how the same tile would keep claiming 187 after
              // the catalogue grew.
              mintableOffers: {
                $sum: { $cond: [ACTIVE_OFFER_MATCH_EXPR, 1, 0] },
              },
              missingMerchantDomains: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        ACTIVE_OFFER_MATCH_EXPR,
                        UNREVIEWED_MERCHANT_DOMAINS_EXPR,
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ],
        sources: [
          {
            $group: {
              _id: { $toLower: { $ifNull: ['$source', 'involve'] } },
              total: { $sum: 1 },
              live: {
                $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
              },
            },
          },
          { $sort: { live: -1, _id: 1 } },
        ],
        categories: [
          {
            $group: {
              _id: { $ifNull: ['$categories', 'Uncategorized'] },
              total: { $sum: 1 },
              live: {
                $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
              },
            },
          },
          { $sort: { live: -1, _id: 1 } },
          { $limit: 8 },
        ],
        media: [
          { $match: { disabled: { $ne: true } } },
          {
            $project: {
              _id: 0,
              logo_desktop: 1,
              logo_mobile: 1,
              logo_circle: 1,
              logo: 1,
              banner: 1,
              banner_mobile: 1,
            },
          },
        ],
      },
    },
  ];
}

export function favoriteInsightsPipeline(
  window: DashboardRangeWindow,
): PipelineStage[] {
  return [
    {
      $match: {
        createdAt: { $gte: window.current.from, $lte: window.current.to },
      },
    },
    { $group: { _id: '$offer_id', favorites: { $sum: 1 } } },
    { $sort: { favorites: -1, _id: 1 } },
    { $limit: 8 },
    {
      $lookup: {
        from: 'offers',
        localField: '_id',
        foreignField: '_id',
        as: 'offer',
      },
    },
    {
      $project: {
        _id: 0,
        offerId: '$_id',
        favorites: 1,
        offerName: {
          $ifNull: [
            { $arrayElemAt: ['$offer.offer_name_display', 0] },
            {
              $ifNull: [
                { $arrayElemAt: ['$offer.offer_name', 0] },
                'Unknown offer',
              ],
            },
          ],
        },
      },
    },
  ];
}

export function pointInsightsPipeline(
  window: DashboardRangeWindow,
): PipelineStage[] {
  return [
    {
      $match: {
        createdAt: { $gte: window.current.from, $lte: window.current.to },
      },
    },
    {
      $project: {
        createdAt: 1,
        action: 1,
        point: 1,
        type: 1,
        user_id: 1,
        category: {
          $switch: {
            branches: [
              {
                case: { $eq: ['$action', 'purchase'] },
                then: 'purchase',
              },
              {
                case: {
                  $regexMatch: {
                    input: { $ifNull: ['$action', ''] },
                    regex: '^reward_quest_social:',
                  },
                },
                then: 'social',
              },
            ],
            default: 'other',
          },
        },
      },
    },
    {
      $facet: {
        summary: [
          { $match: { type: 'add' } },
          {
            $group: {
              _id: null,
              events: { $sum: 1 },
              pointsIssued: { $sum: numericMongoField('$point') },
              uniqueEarners: { $addToSet: '$user_id' },
            },
          },
          {
            $project: {
              _id: 0,
              events: 1,
              pointsIssued: 1,
              uniqueEarners: { $size: '$uniqueEarners' },
            },
          },
        ],
        byCategory: [
          { $match: { type: 'add' } },
          {
            $group: {
              _id: '$category',
              events: { $sum: 1 },
              pointsIssued: { $sum: numericMongoField('$point') },
            },
          },
          { $sort: { events: -1, _id: 1 } },
        ],
        revoked: [
          { $match: { type: 'remove' } },
          {
            $group: {
              _id: null,
              events: { $sum: 1 },
              points: { $sum: numericMongoField('$point') },
            },
          },
        ],
      },
    },
  ];
}

// ─── Presenting ─────────────────────────────────────────────────────────────

export type InsightFacet = Record<string, unknown[]>;

export function conversionStatusCounts(
  facets: RawConversionFacets,
): Record<string, number> {
  const conversionsByStatus: Record<string, number> = {};
  for (const raw of facets.byStatus ?? []) {
    const row = raw as Record<string, unknown>;
    const status = String(row._id ?? 'unknown');
    conversionsByStatus[status] = finiteNumber(row.count);
  }
  return conversionsByStatus;
}

export function presentCurrencyBreakdown(facets: RawConversionFacets) {
  return (facets.currencyBreakdown ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      currency: normalizeBreakdownLabel(row._id, 'UNKNOWN').toUpperCase(),
      conversions: finiteNumber(row.conversions),
      gmv: roundMoney(row.gmv),
      payout: roundMoney(row.payout),
    };
  });
}

export function presentInsightGrowth(
  newUsersInPeriod: number,
  newMycashbackReachInPeriod: number,
  userGrowthFacet: InsightFacet,
) {
  return {
    newGoGoCashUsers: newUsersInPeriod,
    newMyCashbackReach: newMycashbackReachInPeriod,
    registrations: (userGrowthFacet.timeSeries ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        date: String(row._id ?? ''),
        users: finiteNumber(row.users),
      };
    }),
    providerMix: (userGrowthFacet.providers ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        provider: normalizeBreakdownLabel(row._id, 'Unknown'),
        users: finiteNumber(row.users),
      };
    }),
    countryMix: (userGrowthFacet.countries ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        country: normalizeBreakdownLabel(row._id, 'Unknown'),
        users: finiteNumber(row.users),
      };
    }),
  };
}

export function presentCatalogHealth(offerFacet: InsightFacet) {
  const offerHealth = (offerFacet.health?.[0] ?? {}) as Record<string, unknown>;
  const missingPublicLogos = (offerFacet.media ?? []).filter(
    (raw) =>
      !resolvePublicOfferLogo(
        raw as Parameters<typeof resolvePublicOfferLogo>[0],
      ),
  ).length;
  return {
    totalOffers: finiteNumber(offerHealth.total),
    liveOffers: finiteNumber(offerHealth.live),
    disabledOffers: finiteNumber(offerHealth.disabled),
    missingLogo: missingPublicLogos,
    missingBanner: finiteNumber(offerHealth.missingBanner),
    missingTrackingLink: finiteNumber(offerHealth.missingTrackingLink),
    missingCommission: finiteNumber(offerHealth.missingCommission),
    // #1835. `mintableOffers` is not `liveOffers`: the fields above count
    // anything not disabled, while these two count what the mint will
    // actually accept. Naming them apart is the point — a reader comparing
    // `missingMerchantDomains` against `liveOffers` would compute a ratio out
    // of two different populations.
    mintableOffers: finiteNumber(offerHealth.mintableOffers),
    missingMerchantDomains: finiteNumber(offerHealth.missingMerchantDomains),
    sources: (offerFacet.sources ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        source: normalizeBreakdownLabel(row._id, 'involve'),
        total: finiteNumber(row.total),
        live: finiteNumber(row.live),
      };
    }),
    categories: (offerFacet.categories ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        category: normalizeBreakdownLabel(row._id, 'Uncategorized'),
        total: finiteNumber(row.total),
        live: finiteNumber(row.live),
      };
    }),
  };
}

export function presentRewards(pointFacet: InsightFacet) {
  const rewardSummary = (pointFacet.summary?.[0] ?? {}) as Record<
    string,
    unknown
  >;
  const revokedSummary = (pointFacet.revoked?.[0] ?? {}) as Record<
    string,
    unknown
  >;
  return {
    events: finiteNumber(rewardSummary.events),
    pointsIssued: finiteNumber(rewardSummary.pointsIssued),
    uniqueEarners: finiteNumber(rewardSummary.uniqueEarners),
    revokedEvents: finiteNumber(revokedSummary.events),
    pointsRevoked: finiteNumber(revokedSummary.points),
    byCategory: (pointFacet.byCategory ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        category: normalizeBreakdownLabel(row._id, 'other'),
        events: finiteNumber(row.events),
        pointsIssued: finiteNumber(row.pointsIssued),
      };
    }),
  };
}

export function presentIntent(
  clickFacet: InsightFacet,
  clickSummary: Record<string, unknown>,
  latestClickAt: string | null,
  favoriteRows: unknown[],
) {
  const topClickedOffers = (clickFacet.topOffers ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    const id = (row._id ?? {}) as Record<string, unknown>;
    const offerId = finiteNumber(id.offerId);
    return {
      offerId,
      merchantId: finiteNumber(id.merchantId),
      networkId: String(id.source ?? 'involve'),
      offerName: normalizeBreakdownLabel(
        row.offerName,
        offerId ? `Offer ${offerId}` : 'Unknown offer',
      ),
      clicks: finiteNumber(row.clicks),
    };
  });

  return {
    clicks: finiteNumber(clickSummary.clicks),
    uniqueClickers: finiteNumber(clickSummary.uniqueUsers),
    latestClickAt,
    topClickedOffers,
    topFavoritedOffers: (favoriteRows ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        offerId: String(row.offerId ?? ''),
        offerName: normalizeBreakdownLabel(row.offerName, 'Unknown offer'),
        favorites: finiteNumber(row.favorites),
      };
    }),
  };
}

export function presentConversionTopOffers(facets: RawConversionFacets) {
  return (facets.topOffers ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    const id = (row._id ?? {}) as Record<string, unknown>;
    const latest = (row.latest ?? {}) as Record<string, unknown>;
    return {
      offerId: finiteNumber(id.offerId),
      offerName: String(latest.offerName ?? 'Unknown offer'),
      merchantId: finiteNumber(latest.merchantId),
      networkId: String(id.networkId ?? 'involve'),
      providerAccount: String(id.providerAccount ?? 'default'),
      conversions: finiteNumber(row.conversions),
      gmv: roundMoney(row.gmv),
      payout: roundMoney(row.payout),
      currency: DASHBOARD_CURRENCY,
    };
  });
}

export function presentNetworkBreakdown(facets: RawConversionFacets) {
  return (facets.networkBreakdown ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    const networkId = String(row._id ?? 'unknown');
    return {
      networkId,
      networkName: networkName(networkId),
      offersCount: Array.isArray(row.offerIds) ? row.offerIds.length : 0,
      conversions: finiteNumber(row.conversions),
      gmv: roundMoney(row.gmv),
      payout: roundMoney(row.payout),
      currency: DASHBOARD_CURRENCY,
    };
  });
}

export function buildInsightAlerts(input: {
  now: Date;
  window: DashboardRangeWindow;
  current: ConversionTotals;
  prior: ConversionTotals | null;
  buckets: DashboardWithdrawBuckets;
  withdrawAggregation: DashboardWithdrawAggregation;
  withdrawQueue: ReturnType<typeof withdrawQueueFromRows>;
  unknownConversionCount: number;
  catalogHealth: ReturnType<typeof presentCatalogHealth>;
  latestConversionAt: string | null;
  latestClickAt: string | null;
}): DashboardAlertRow[] {
  const {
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
  } = input;
  const alerts: DashboardAlertRow[] = [];
  if (withdrawQueue.pendingAgeBuckets.over48h > 0) {
    alerts.push({
      id: 'withdraw-aged',
      category: 'withdrawals',
      severity: 'high',
      title: 'Aged withdrawals require review',
      body: `${withdrawQueue.pendingAgeBuckets.over48h} pending request(s) are older than 48 hours.`,
      href: '/withdraw?status=pending',
      metric: 'pending_withdrawals_over_48h',
      evidence: withdrawQueue.oldestPendingAt
        ? `Oldest pending request: ${withdrawQueue.oldestPendingAt}`
        : undefined,
    });
  } else if (buckets.pending.count > 0) {
    alerts.push({
      id: 'withdraw-pending',
      category: 'withdrawals',
      severity: 'medium',
      title: 'Withdrawal queue needs attention',
      body: `${buckets.pending.count} pending request(s) (${buckets.pending.total.toLocaleString()} total).`,
      href: '/withdraw?status=pending',
      metric: 'pending_withdrawals',
      evidence: `${buckets.pending.count} pending in ${DASHBOARD_CURRENCY}`,
    });
  }
  if (unknownConversionCount > 0) {
    alerts.push({
      id: 'conversion-status-unknown',
      category: 'data-quality',
      severity: 'high',
      title: 'Unknown conversion statuses require review',
      body: `${unknownConversionCount} conversion(s) have an unrecognized status. Their money is excluded until normalized.`,
      href: '/conversion',
      metric: 'unknown_conversion_statuses',
      evidence: `${unknownConversionCount} unmapped conversion status row(s)`,
    });
  }
  if (withdrawAggregation.awaitingPayoutDetailsCount > 0) {
    alerts.push({
      id: 'withdraw-awaiting-payout-details',
      category: 'withdrawals',
      severity: 'medium',
      title: 'Withdrawals waiting on member bank details',
      body: `${withdrawAggregation.awaitingPayoutDetailsCount} request(s) are reserved until the member corrects payout details.`,
      href: '/withdraw?status=awaiting_payout_details',
      metric: 'awaiting_payout_details',
      evidence: `${withdrawAggregation.awaitingPayoutDetailsCount} awaiting-details row(s)`,
    });
  }
  if (withdrawAggregation.unknownCount > 0) {
    alerts.push({
      id: 'withdraw-status-unknown',
      category: 'data-quality',
      severity: 'high',
      title: 'Unknown withdrawal statuses require review',
      body: `${withdrawAggregation.unknownCount} withdrawal request(s) have an unrecognized status and are excluded from status totals.`,
      href: '/withdraw',
      metric: 'unknown_withdraw_statuses',
      evidence: `${withdrawAggregation.unknownCount} unmapped withdrawal row(s)`,
    });
  }

  const conversionDeltaPct =
    prior && prior.count >= 20
      ? Math.round(((current.count - prior.count) / prior.count) * 1000) / 10
      : null;
  if (conversionDeltaPct != null && conversionDeltaPct <= -30) {
    alerts.push({
      id: 'conversion-drop',
      category: 'commercial',
      severity: 'medium',
      title: 'Conversions dropped versus the prior period',
      body: `Commercial conversions are down ${Math.abs(conversionDeltaPct)}% with a sufficient comparison sample.`,
      href: '/conversion',
      metric: 'conversion_period_delta',
      evidence: `${current.count} current vs ${prior?.count ?? 0} prior`,
      deltaPct: conversionDeltaPct,
    });
  }

  // #1835. `medium`, not `low`: this is not a completeness gap like the media
  // one below it. An offer with no reviewed authority rejects any product URL
  // whose host the fallback does not happen to cover, which has already cost
  // real click-outs (see the 2026-08-07 note in reviewedMerchantAuthorities).
  // It is not `high` either — it is a standing backlog rather than a new
  // outage, and a permanent card at the top of the list devalues the ones
  // that mean something is on fire right now.
  //
  // The body stays source-neutral on purpose. For most sources the fallback
  // is `[preview_url]`, but for accesstrade it is `[]` — naming preview_url
  // here would point an accesstrade operator at the one field that source
  // deliberately refuses to consult.
  if (catalogHealth.missingMerchantDomains > 0) {
    alerts.push({
      id: 'catalog-merchant-authority-gap',
      category: 'catalog',
      severity: 'medium',
      title: 'Mintable offers have no reviewed merchant domains',
      body: `${catalogHealth.missingMerchantDomains} of ${catalogHealth.mintableOffers} mintable offer(s) have no reviewed merchant domain, so the mint has no curated host to authorize product links against and falls back to whatever the partner supplied.`,
      href: '/brands',
      metric: 'catalog_merchant_authority_gap',
      evidence: `${catalogHealth.missingMerchantDomains}/${catalogHealth.mintableOffers} unconfigured — #1835 backlog, not an outage. Populate with: npm run inventory:merchant-domain-authority`,
    });
  }

  const catalogMediaGap =
    catalogHealth.missingLogo + catalogHealth.missingBanner;
  if (catalogMediaGap > 0) {
    alerts.push({
      id: 'catalog-media-gaps',
      category: 'catalog',
      severity: 'low',
      title: 'Live brand media is incomplete',
      body: `${catalogHealth.missingLogo} live offer(s) lack a usable public logo and ${catalogHealth.missingBanner} lack a banner.`,
      href: '/brands',
      metric: 'catalog_media_gaps',
      evidence: `${catalogMediaGap} missing required media field(s)`,
    });
  }

  const isCurrentWindow =
    Math.abs(now.getTime() - window.current.to.getTime()) <= MS_DAY;
  const freshnessThreshold = now.getTime() - 3 * MS_DAY;
  const conversionStale =
    latestConversionAt != null &&
    new Date(latestConversionAt).getTime() < freshnessThreshold;
  const clickStale =
    latestClickAt != null &&
    new Date(latestClickAt).getTime() < freshnessThreshold;
  if (isCurrentWindow && conversionStale && clickStale) {
    alerts.push({
      id: 'activity-ingestion-stale',
      category: 'data-quality',
      severity: 'high',
      title: 'Commercial activity ingestion may be stale',
      body: 'Both the latest conversion and affiliate click are more than 72 hours old.',
      href: '/conversion',
      metric: 'commercial_ingestion_freshness',
      evidence: `Conversion ${latestConversionAt}; click ${latestClickAt}`,
    });
  }
  return alerts;
}

export function buildInsightDataQuality(input: {
  attributedCount: number;
  attributionCoveragePct: number | null;
  unknownConversionCount: number;
  withdrawAggregation: DashboardWithdrawAggregation;
  usersMissingCreatedAt: number;
  usersWithFutureCreatedAt: number;
  latestConversionAt: string | null;
  latestClickAt: string | null;
}) {
  const {
    attributedCount,
    attributionCoveragePct,
    unknownConversionCount,
    withdrawAggregation,
    usersMissingCreatedAt,
    usersWithFutureCreatedAt,
    latestConversionAt,
    latestClickAt,
  } = input;
  const dataQualityNotices: string[] = [];
  if (attributionCoveragePct != null && attributionCoveragePct < 95) {
    dataQualityNotices.push(
      `${attributionCoveragePct}% of conversions have a parsed user reference.`,
    );
  }
  if (unknownConversionCount > 0) {
    dataQualityNotices.push(
      `${unknownConversionCount} conversion(s) use unmapped statuses.`,
    );
  }
  if (withdrawAggregation.unknownCount > 0) {
    dataQualityNotices.push(
      `${withdrawAggregation.unknownCount} withdrawal(s) use unmapped statuses.`,
    );
  }
  if (usersMissingCreatedAt > 0 || usersWithFutureCreatedAt > 0) {
    dataQualityNotices.push(
      `${usersMissingCreatedAt} GoGoCash user(s) are missing createdAt and ${usersWithFutureCreatedAt} have future createdAt; totals include them, registration charts do not.`,
    );
  }
  return {
    level:
      dataQualityNotices.length === 0
        ? ('high' as const)
        : ('limited' as const),
    notices: dataQualityNotices,
    latestConversionAt,
    latestClickAt,
    attributedConversions: attributedCount,
    attributionCoveragePct,
    unknownConversionStatuses: unknownConversionCount,
    unknownWithdrawalStatuses: withdrawAggregation.unknownCount,
  };
}
