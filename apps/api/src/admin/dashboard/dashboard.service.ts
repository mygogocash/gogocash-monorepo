import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, type PipelineStage } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  cutMoney2,
  cutMoney2Expression,
  cutMoneyToMinor,
  cutMoneyToMinorExpression,
  sumMoneyLines,
} from 'src/withdraw/cut-money';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { UPSIZE_MAX_CAP_FIELDS } from 'src/withdraw/upsize-max-cap';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { notSelfVoidedMongoFilter } from 'src/withdraw/withdraw-dual-payout';
import { AWAITING_PAYOUT_DETAILS } from 'src/withdraw/withdraw-status';
import { ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES } from '@gogocash/contracts';
import { Quest } from 'src/point/schemas/quest.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  resolvePublicOfferLogo,
  type OfferLogoFields,
} from 'src/offer/offer-logo.util';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { PURCHASE_CREDIT_ACTIONS } from 'src/point/purchase-balance-only';
import {
  BANGKOK_TIMEZONE,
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
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  clampRequestedMarket,
  isEmptyCountryAssignment,
  marketScopeFilter,
  mergeMarketScope,
  type AdminCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

type DashboardBucket = {
  count: number;
  total: number;
  oldestAt?: string | null;
};

type DashboardWithdrawBuckets = {
  pending: DashboardBucket & { oldestAt: string | null };
  approved: DashboardBucket;
  rejected: DashboardBucket;
};

type DashboardWithdrawAggregation = {
  buckets: DashboardWithdrawBuckets;
  unknownCount: number;
  awaitingPayoutDetailsCount: number;
};

type ConversionTotals = {
  count: number;
  totalPayout: number;
  totalSaleAmount: number;
};

type RawConversionFacets = {
  currentTotals?: unknown[];
  priorTotals?: unknown[];
  byStatus?: unknown[];
  currencyBreakdown?: unknown[];
  dataQuality?: unknown[];
  topOffers?: unknown[];
  networkBreakdown?: unknown[];
  timeSeries?: unknown[];
  priorCurrencyBreakdown?: unknown[];
  topOfferCurrencies?: unknown[];
  networkCurrencies?: unknown[];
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

const DASHBOARD_CURRENCY = 'THB' as const;
// `yet to consume` (#5456, founder 4 Nov 2026): Involve's word for a travel
// booking whose stay has not happened yet. It is open money, like pending, so
// it counts in every total pending counts in and is never an unknown status.
const FINANCIAL_INCLUDED_STATUSES = [
  'approved',
  'pending',
  'paid',
  'yet to consume',
] as const;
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
    // #2874 `CASHBACK_ALLOWED_CLAUSE`: a missing field is not `false`, so
    // only an explicit `false` drops out.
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
const UNREVIEWED_MERCHANT_DOMAINS_EXPR = mongoose.trusted({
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
});

function finiteNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/**
 * #3106: a money figure on the dashboard, cut to 2 decimals and never rounded.
 * The pipelines add rows that were already cut (`moneyLine`), so on a MongoDB
 * total this only settles binary dust; it never rounds a satang up.
 */
function moneyFigure(value: unknown): number {
  return cutMoney2(finiteNumber(value));
}

function isoDate(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function emptyWithdrawBuckets(): DashboardWithdrawBuckets {
  return {
    pending: { count: 0, total: 0, oldestAt: null },
    approved: { count: 0, total: 0 },
    rejected: { count: 0, total: 0 },
  };
}

function normalizeWithdrawStatus(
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
      buckets[status].total = sumMoneyLines([
        buckets[status].total,
        moneyFigure(row.totalAmount),
      ]);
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

function withdrawQueueFromRows(rows: unknown[]) {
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
    pendingGross: moneyFigure(pending?.totalAmount),
    pendingNet: moneyFigure(pending?.netAmount),
    approvedGross: sumMoneyLines(
      approvedRows.map((row) => moneyFigure(row.totalAmount)),
    ),
    approvedNet: sumMoneyLines(
      approvedRows.map((row) => moneyFigure(row.netAmount)),
    ),
    feesCollected: sumMoneyLines(
      approvedRows.map((row) => moneyFigure(row.feeAmount)),
    ),
  };
}

function conversionTotals(value: unknown): ConversionTotals {
  const row = (value ?? {}) as Record<string, unknown>;
  return {
    count: finiteNumber(row.count),
    totalPayout: moneyFigure(row.totalPayout),
    totalSaleAmount: moneyFigure(row.totalSaleAmount),
  };
}

function numericMongoField(field: string) {
  return mongoose.trusted({
    $convert: {
      input: field,
      to: 'double',
      onError: 0,
      onNull: 0,
    },
  });
}

function conversionMatch(window: { from: Date; to: Date }) {
  return mongoose.trusted({
    $match: {
      datetime_conversion: { $gte: window.from, $lte: window.to },
    },
  });
}

function dashboardCommercialConversionScope(
  window?: { from: Date; to: Date },
  countrySet: AdminCountrySet = 'all',
) {
  return mongoose.trusted({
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
  });
}

/**
 * An assignment that resolved to no countries (for example a region scope
 * whose region record is missing) is refused. `marketScopeFilter([])` matches
 * nothing, but several blocks here have no market on their rows and would
 * still answer, so the dashboard refuses outright instead.
 */
function refuseEmptyCountryAssignment(access: AdminGeoAccess): void {
  if (isEmptyCountryAssignment(access.countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
}

/**
 * #3678: the countries one insights request may read. A requested market only
 * ever narrows the admin's own set (`clampRequestedMarket`), and no market
 * keeps that set unchanged.
 *
 * A market outside the set is refused, not answered with an empty dashboard:
 * several blocks here have no market on their rows (MyCashback reach, clicks,
 * catalogue health, rewards, quests, growth_truth) and would sit beside zeros
 * as if they were that market's numbers.
 */
function insightsCountrySet(
  market: string | undefined,
  access: AdminGeoAccess,
): AdminCountrySet {
  refuseEmptyCountryAssignment(access);
  const clamped = clampRequestedMarket(market, access.countrySet);
  if (clamped.kind === 'empty') {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
  return clamped.kind === 'value' ? [clamped.value] : access.countrySet;
}

function normalizedMongoString(field: string, casing: 'lower' | 'upper') {
  // Trimmed as well as cased: a padded legacy value ('  PAID  ', ' thb ') would
  // otherwise fail every $in below and drop its money out of the totals. Mirrors
  // the JS canonicalisers, which all trim before comparing.
  const value = mongoose.trusted({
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
  });
  return casing === 'lower'
    ? mongoose.trusted({ $toLower: value })
    : mongoose.trusted({ $toUpper: value });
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
  return mongoose.trusted({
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
  });
}

/**
 * #3106: one stored amount as a dashboard money line, cut to 2 decimals before
 * any `$sum` adds it, so a total is the sum of cut lines.
 */
function moneyLine(field: string) {
  return cutMoney2Expression(numericMongoField(field));
}

function financiallyEligibleAmount(field: string) {
  return mongoose.trusted({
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
      moneyLine(field),
      0,
    ],
  });
}

function nativeFinanciallyEligibleAmount(field: string) {
  return mongoose.trusted({
    $cond: [
      {
        $in: [
          normalizedMongoString('$conversion_status', 'lower'),
          FINANCIAL_INCLUDED_STATUSES,
        ],
      },
      moneyLine(field),
      0,
    ],
  });
}

/**
 * #3679 (D22, decided 25 Oct 2026): dashboard money is shown per currency,
 * in that currency, and amounts in different currencies are never added
 * together. One money line per currency: the conversions in that currency
 * (every status, like the conversion counts) and the eligible sale and
 * payout in that currency, each row cut to 2 decimals before the sum. It
 * is the `currencyBreakdown` rule.
 */
function currencyMoneyAccumulators() {
  return {
    conversions: mongoose.trusted({ $sum: 1 }),
    gmv: mongoose.trusted({
      $sum: nativeFinanciallyEligibleAmount('$sale_amount'),
    }),
    payout: mongoose.trusted({
      $sum: nativeFinanciallyEligibleAmount('$payout'),
    }),
  };
}

/** The currency a conversion's money is shown in: trimmed, upper case. */
function conversionCurrencyKey() {
  return normalizedMongoString('$currency', 'upper');
}

/**
 * The Top brands row identity. `topOfferCurrencies` groups by the same keys
 * plus the currency (#3679). The topOffers `$lookup` reads `_id.offerId`
 * and `_id.networkId`, so keep these names.
 */
function topOfferGroupId() {
  return {
    networkId: mongoose.trusted({
      $toLower: { $ifNull: ['$source', 'involve'] },
    }),
    providerAccount: mongoose.trusted({
      $ifNull: [
        '$provider_account',
        { $ifNull: ['$network_account', 'default'] },
      ],
    }),
    offerId: '$offer_id',
  };
}

/** The By partner row identity (#3679, as `topOfferGroupId`). */
function networkGroupId() {
  return mongoose.trusted({ $toLower: { $ifNull: ['$source', 'involve'] } });
}

/** One money line per currency, as `currencyBreakdown` rows (#3679). */
type DashboardCurrencyMoney = {
  currency: string;
  conversions: number;
  gmv: number;
  payout: number;
};

function currencyMoneyLine(
  currency: unknown,
  row: Record<string, unknown>,
): DashboardCurrencyMoney {
  return {
    currency: normalizeBreakdownLabel(currency, 'UNKNOWN').toUpperCase(),
    conversions: finiteNumber(row.conversions),
    gmv: moneyFigure(row.gmv),
    payout: moneyFigure(row.payout),
  };
}

/** Most conversions first, then by currency code, as the facets sort. */
function byConversionsThenCurrency(
  a: DashboardCurrencyMoney,
  b: DashboardCurrencyMoney,
): number {
  if (a.conversions !== b.conversions) return b.conversions - a.conversions;
  return a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0;
}

/**
 * #3679: per-currency money lines grouped by a row identity (the facet
 * `_id` without its `currency`), so each Top brands and By partner row gets
 * only its own lines.
 */
function currencyMoneyByRow(
  rows: unknown[] | undefined,
  keyOf: (id: Record<string, unknown>) => string,
): Map<string, DashboardCurrencyMoney[]> {
  const byRow = new Map<string, DashboardCurrencyMoney[]>();
  for (const raw of rows ?? []) {
    const row = raw as Record<string, unknown>;
    const id = (row._id ?? {}) as Record<string, unknown>;
    const key = keyOf(id);
    const lines = byRow.get(key) ?? [];
    lines.push(currencyMoneyLine(id.currency, row));
    byRow.set(key, lines);
  }
  for (const lines of byRow.values()) lines.sort(byConversionsThenCurrency);
  return byRow;
}

/*
 * BE-27 (#4366, founder decision 1 Nov 2026: gross share). GoGoCash's share
 * of partner commission, per currency: for the orders the commission
 * (`payout`) counts, the commission minus the cashback members get for those
 * orders, as their wallets show it. So commission = member cashback + share,
 * to the satang. Referral bonuses, rewards, compensation, MyCashback and
 * withdrawal fees stay their own figures and are not taken off.
 */

/**
 * The Fee Structure the wallet prices each order with (`FeeRate.system` and
 * `FeeRate.max_cap`), or null when either is not a finite number: the share
 * is then left out, never worked out on a guessed fee.
 */
type WalletFee = { system: number; max_cap: number };

function walletFeeOf(raw: unknown): WalletFee | null {
  const fee = (raw ?? {}) as Record<string, unknown>;
  const system = fee.system;
  const maxCap = fee.max_cap;
  return typeof system === 'number' &&
    Number.isFinite(system) &&
    typeof maxCap === 'number' &&
    Number.isFinite(maxCap)
    ? { system, max_cap: maxCap }
    : null;
}

/**
 * BE-27 (#4366): how long the share read may run on the database. It is the
 * only dashboard read that joins `offers` once per order, so it is its own
 * read with its own bound, beside the others: past the bound MongoDB stops
 * it and the dashboard answers without the share, as when the fee cannot be
 * read. The other blocks never wait on it for more than this.
 */
const SHARE_READ_MAX_TIME_MS = 3_000;

/**
 * The conversion fields the share read keeps: the window, status, currency
 * and commission it groups, the offer join's identity, who the order
 * belongs to, and what the wallet's `payoutNew` stages read. The spec walks
 * the stages and fails when one they read is missing here. The raw partner
 * payload never enters.
 */
const SHARE_CONVERSION_FIELDS = {
  datetime_conversion: 1,
  conversion_status: 1,
  currency: 1,
  payout: 1,
  offer_id: 1,
  offer_name: 1,
  source: 1,
  catalog_offer_id: 1,
  catalog_offer_source: 1,
  user_id: 1,
  aff_sub1: 1,
  createdAt: 1,
  attribution_source: 1,
  catalog_max_cap: 1,
  catalog_policy_version: 1,
  catalog_currency: 1,
  original_currency: 1,
  quest_synthetic_reward: 1,
  terms_fee_percent: 1,
  terms_max_cap: 1,
  locked_cashback: 1,
  upsize_window_matched: 1,
  upsize_max_cap_snapshot: 1,
} as const;

/** The offer fields the wallet's Max cap reads (`buildConversionMaxCapExpression`). */
const OFFER_CAP_FIELDS: Record<string, 1> = {
  max_cap: 1,
  ...Object.fromEntries(UPSIZE_MAX_CAP_FIELDS.map((field) => [field, 1])),
};

/**
 * True when a member's wallet holds the order. The wallet reads a member's
 * orders by `user_id` (an ObjectId) or, for a legacy row, by an `aff_sub1`
 * of exactly `user_id:<their id>` (`buildUserConversionScopeFilter`). A
 * guest click (`user_id:guest`), a hand-pasted link or no tag at all is in
 * no wallet. `(?![\s\S])` ends the match at the end of the text, where `$`
 * would also let a trailing newline through, which the wallet's exact match
 * does not.
 */
function heldByAWallet() {
  return {
    $or: [
      { $eq: [{ $type: '$user_id' }, 'objectId'] },
      {
        $regexMatch: {
          input: mongoose.trusted({
            $cond: [
              { $eq: [{ $type: '$aff_sub1' }, 'string'] },
              '$aff_sub1',
              '',
            ],
          }),
          regex: '^user_id:[0-9a-f]{24}(?![\\s\\S])',
        },
      },
    ],
  };
}

/**
 * What one order pays its member, as the wallet's totals read `payoutNew`
 * (`payout > 0 ? payout : 0`, withdraw.service.ts), in whole satang or
 * cents: a number above 0 is cut to 2 decimals; anything else adds 0, and
 * so does an order no member's wallet holds, whose whole commission is
 * GoGoCash's.
 */
function walletCashbackMinor() {
  return mongoose.trusted({
    $cond: [
      {
        $and: [
          heldByAWallet(),
          { $isNumber: '$payoutNew' },
          { $gt: ['$payoutNew', 0] },
        ],
      },
      cutMoneyToMinorExpression('$payoutNew'),
      0,
    ],
  });
}

/**
 * The share read. The orders whose commission counts (approved, pending,
 * paid and yet to consume, the `nativeFinanciallyEligibleAmount` statuses) in this window and
 * the one before, in the commission's own scope (the main read's first
 * stage), each priced by the wallet's own offer join and `payoutNew` stages
 * (#2848) on the commission as the commission sum reads it. One row per
 * window and stored currency key, with the commission and the member
 * cashback in whole satang or cents, so neither sum carries binary dust.
 * One flat pass: each order is joined once, never per window.
 */
function currencySharePipeline(
  window: DashboardRangeWindow,
  countrySet: AdminCountrySet,
  fee: WalletFee,
): PipelineStage[] {
  return [
    dashboardCommercialConversionScope(
      {
        from: window.prior?.from ?? window.current.from,
        to: window.current.to,
      },
      countrySet,
    ),
    // Only the orders the commission counts reach the offer join below. The
    // scope runs from the window before's start to now, but the window before
    // ends at this window's minute one period earlier (#5540): an order
    // between the two is in neither window, so it is not priced.
    {
      $match: {
        $expr: {
          $in: [
            normalizedMongoString('$conversion_status', 'lower'),
            FINANCIAL_INCLUDED_STATUSES,
          ],
        },
        ...(window.prior
          ? {
              $or: [
                {
                  datetime_conversion: mongoose.trusted({
                    $gte: window.current.from,
                  }),
                },
                {
                  datetime_conversion: mongoose.trusted({
                    $lte: window.prior.to,
                  }),
                },
              ],
            }
          : {}),
      },
    },
    { $project: SHARE_CONVERSION_FIELDS },
    // The commission sum reads `payout` as a number (`numericMongoField`).
    // The wallet's stages below do arithmetic on it, which MongoDB refuses
    // for text and would fail the read, so they price that same number.
    { $addFields: { payout: numericMongoField('$payout') } },
    {
      // The wallet's join (listCheckWithdrawNew): offer_id is unique only
      // within a source, so the offer is matched on both, and `$limit: 1`
      // keeps one row per order. Only the cap fields come along. Served by
      // `offer_lookup_offer_id_v1` ({ offer_id: 1 }): the `$ifNull` around
      // `source` keeps the { source, offer_id } index out of it.
      $lookup: {
        from: 'offers',
        let: buildConversionOfferLookupVariables(),
        pipeline: [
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
          { $project: OFFER_CAP_FIELDS },
        ],
        as: 'offer',
      },
    },
    { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
    ...buildConversionPayoutStages({
      feeSystemPercent: fee.system,
      feeMaxCap: fee.max_cap,
      maxCapEnforceFrom: resolveMaxCapEnforceFrom(
        process.env.MAX_CAP_ENFORCE_FROM,
      ),
    }),
    {
      $group: {
        _id: {
          // Only the two windows' orders reach here, and the window before
          // ends before this one starts.
          period: window.prior
            ? mongoose.trusted({
                $cond: [
                  { $gte: ['$datetime_conversion', window.current.from] },
                  'current',
                  'prior',
                ],
              })
            : 'current',
          currency: conversionCurrencyKey(),
        },
        commission: mongoose.trusted({
          $sum: cutMoneyToMinorExpression(numericMongoField('$payout')),
        }),
        memberCashback: mongoose.trusted({ $sum: walletCashbackMinor() }),
      },
    },
  ];
}

/** The share rows of each window, keyed as the money lines: `_id` is the stored currency key. */
type CurrencyShareRows = { current: unknown[]; prior: unknown[] };

/** The share read's rows split by window, or null when they are not rows. */
function currencyShareRows(rows: unknown): CurrencyShareRows | null {
  if (!Array.isArray(rows)) return null;
  const split: CurrencyShareRows = { current: [], prior: [] };
  for (const raw of rows) {
    const row = (raw ?? {}) as Record<string, unknown>;
    const id = (row._id ?? {}) as Record<string, unknown>;
    if (id.period !== 'current' && id.period !== 'prior') return null;
    split[id.period].push({ ...row, _id: id.currency });
  }
  return split;
}

/**
 * A failed read in a log line: the error's name and, when it is one word,
 * the server's code (for example MaxTimeMSExpired). Never the message,
 * which can name hosts.
 */
function readFailure(error: unknown): string {
  const name = error instanceof Error ? error.name : 'unknown error';
  const codeName = (error as { codeName?: unknown } | null)?.codeName;
  return typeof codeName === 'string' && /^[A-Za-z]+$/.test(codeName)
    ? `${name} ${codeName}`
    : name;
}

/**
 * #4965: how long the read of the money waiting on member bank details may
 * run on the database. It is a read of its own beside the others, as the
 * share read is: past the bound MongoDB stops it, and the answer carries
 * `awaitingPayoutDetailsByCurrency: null` while every other block answers.
 */
const AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS = 3_000;

/**
 * #4965: one currency's requests waiting on member bank details and their
 * money (`AdminV2AwaitingPayoutDetailsMoney` in `@gogocash/contracts`).
 */
type AwaitingPayoutDetailsMoney = {
  currency: string;
  count: number;
  total: number;
};

/**
 * #4965: the requests waiting on member bank details and their money, one
 * line per currency, in the admin's countries (`mergeMarketScope`, so TH
 * also counts the requests stored without a market).
 *
 * - Every currency, not only the THB status buckets: amounts in different
 *   currencies are never added together (D22, #4416).
 * - A request is its own row (`parent_withdraw_id` null or missing, as the
 *   admin list reads it), so the count is requests, never rows (#5130
 *   review M1). Its money adds each live MyCashback half (a row whose
 *   `parent_withdraw_id` is the request and whose void is not set), whatever
 *   the half's market, as the admin list folds it in
 *   (`liveCompanionMongoFilter` in `AdminService.getWithdrawAll`), while the
 *   half's money is still to be sent: its status, trimmed and lower case,
 *   is one of `ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES`, the ledger's
 *   reserved-but-unsent pair (`isUnsentReservedWithdrawStatus`); a half
 *   stored with a padded status never moved with its request. A half
 *   rejected or returned is back in the member's balance, one approved,
 *   paid or completed on its own has already left GoGoCash, and one with a
 *   status outside the vocabulary (a legacy `cancelled`) is in neither:
 *   none of them adds anything. Since #4809 the list's amount cell folds in
 *   a waiting request's half by the same rule (`foldedCompanionByRequest`),
 *   so this figure differs from the list's rows only by each request's fee,
 *   plus any second half (a row folds in one half per request; this adds
 *   every one). A half whose request is not waiting adds nothing. The half
 *   is in the request's currency.
 * - A request whose own MyCashback void is set (#4809) no longer settles, so
 *   it holds no money and is no request (`notSelfVoidedMongoFilter`).
 * - The money is `amount_total` before the withdrawal fee, as the page added
 *   it before #4965; the admin list's rows show the transfer amount, which
 *   is less by each request's fee. Each row is cut to whole satang or cents
 *   before the sum (#3106); the total is divided by 100 once, in
 *   `awaitingPayoutDetailsLines`.
 *
 * Served by `status_1_createdAt_-1`, or `market_1_status_1_createdAt_-1` for a
 * country admin, and the halves by `parent_withdraw_id_1_status_1`
 * (`withdraw.schema.ts`): one indexed look-up per waiting request.
 */
function awaitingPayoutDetailsPipeline(
  countrySet: AdminCountrySet,
): PipelineStage[] {
  return [
    {
      $match: mergeMarketScope(
        {
          status: AWAITING_PAYOUT_DETAILS,
          parent_withdraw_id: null,
          ...notSelfVoidedMongoFilter(),
        },
        countrySet,
      ),
    },
    {
      $lookup: {
        from: 'withdraws',
        localField: '_id',
        foreignField: 'parent_withdraw_id',
        pipeline: [
          {
            $match: {
              ...notSelfVoidedMongoFilter(),
              $expr: {
                $in: [
                  normalizedMongoString('$status', 'lower'),
                  [...ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES],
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
        _id: normalizedMongoString('$currency', 'upper'),
        count: mongoose.trusted({ $sum: 1 }),
        minor: mongoose.trusted({
          $sum: {
            $add: [
              cutMoneyToMinorExpression(numericMongoField('$amount_total')),
              {
                $sum: {
                  $map: {
                    input: '$halves',
                    as: 'half',
                    in: cutMoneyToMinorExpression(
                      numericMongoField('$$half.amount_total'),
                    ),
                  },
                },
              },
            ],
          },
        }),
      },
    },
    { $sort: { count: -1, _id: 1 } },
  ];
}

/**
 * #4965: the lines of the bank-details read, most requests first, then by
 * the stored code; or null when a row is not a whole number of requests
 * (at least one) and of satang or cents. Never a guessed line.
 */
function awaitingPayoutDetailsLines(
  rows: unknown,
): AwaitingPayoutDetailsMoney[] | null {
  if (!Array.isArray(rows)) return null;
  const lines: AwaitingPayoutDetailsMoney[] = [];
  for (const raw of rows) {
    const row = (raw ?? {}) as Record<string, unknown>;
    const minor = wholeMinor(row.minor);
    const count = row.count;
    if (minor === null || !Number.isSafeInteger(count) || Number(count) < 1) {
      return null;
    }
    lines.push({
      currency: normalizeBreakdownLabel(row._id, 'UNKNOWN').toUpperCase(),
      count: Number(count),
      total: minor / 100,
    });
  }
  return lines;
}

/** A period line, with GoGoCash's share when it can be worked out. */
type DashboardPeriodMoney = DashboardCurrencyMoney & {
  memberCashback?: number;
  gogocashShare?: number;
};

/** A facet `_id` as a map key: the stored currency key, never its label. */
function currencyRowKey(id: unknown): string {
  return JSON.stringify(id ?? null);
}

/** A sum in whole satang or cents, or null when it is not one. */
function wholeMinor(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

/** A line's currency in a log line: a 3-letter code or UNKNOWN, never stored text. */
function loggedCurrency(label: string): string {
  return /^[A-Z]{3}$/.test(label) ? label : 'UNKNOWN';
}

/**
 * The period's lines (`currencyBreakdown`, `priorCurrencyBreakdown`). With
 * share rows, each line also carries its member cashback and GoGoCash's
 * share (`payout` minus the cashback), from the share row of the same
 * stored currency key; a line with no share row had no order whose
 * commission counts. A line keeps only its money, never a guessed share,
 * when its row's sums are not whole satang or its commission is not the
 * line's `payout` (an order that changed between the two reads, for
 * example): `payout` = `memberCashback` + `gogocashShare` would not hold to
 * the satang. Each such line is named in `dropped` (its currency code and
 * the reason only), for one log line per request.
 */
function periodMoneyLines(
  rows: unknown[] | undefined,
  shareRows: unknown[] | null,
  period: 'this period' | 'period before',
  dropped: string[],
): DashboardPeriodMoney[] {
  const shares = new Map<string, Record<string, unknown>>();
  for (const raw of shareRows ?? []) {
    const row = raw as Record<string, unknown>;
    shares.set(currencyRowKey(row._id), row);
  }
  return (rows ?? []).map((raw): DashboardPeriodMoney => {
    const row = raw as Record<string, unknown>;
    const line = currencyMoneyLine(row._id, row);
    if (shareRows === null) return line;
    const share = shares.get(currencyRowKey(row._id));
    const commission = share ? wholeMinor(share.commission) : 0;
    const memberCashback = share ? wholeMinor(share.memberCashback) : 0;
    if (commission === null || memberCashback === null) {
      dropped.push(
        `${loggedCurrency(line.currency)} ${period}: not whole satang`,
      );
      return line;
    }
    if (commission !== cutMoneyToMinor(line.payout)) {
      dropped.push(
        `${loggedCurrency(line.currency)} ${period}: commission differs`,
      );
      return line;
    }
    return {
      ...line,
      memberCashback: memberCashback / 100,
      gogocashShare: (commission - memberCashback) / 100,
    };
  });
}

/** A Top brands identity as a map key. Value types are kept, as Mongo groups them. */
function topOfferKey(id: Record<string, unknown>): string {
  return JSON.stringify([
    id.networkId ?? null,
    id.providerAccount ?? null,
    id.offerId ?? null,
  ]);
}

/** A By partner identity as a map key. */
function networkKey(networkId: unknown): string {
  return JSON.stringify(networkId ?? null);
}

function percentage(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function normalizeBreakdownLabel(value: unknown, fallback: string): string {
  const text = String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  return text || fallback;
}

function totalsGroup() {
  return mongoose.trusted({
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
  });
}

/**
 * #3677: the brand logo for a Top brands row. Joined after the top eight are
 * picked, so it costs eight indexed offer reads, not one per conversion.
 *
 * The join follows `buildConversionOfferLookupVariables`: a manual activation
 * carries the catalogue identity that owns the brand's display, so it wins over
 * the provider identity the row is grouped by. Only the fields
 * `resolvePublicOfferLogo` reads leave the offers collection.
 */
function topOfferLogoLookup() {
  return mongoose.trusted({
    $lookup: {
      from: 'offers',
      let: {
        oid: { $ifNull: ['$latest.catalogOfferId', '$_id.offerId'] },
        src: { $ifNull: ['$latest.catalogOfferSource', '$_id.networkId'] },
      },
      pipeline: [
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
      as: 'offer',
    },
  });
}

/** The joined offer's public logo, or null when it has none or is missing. */
function topOfferLogoUrl(joined: unknown): string | null {
  const offer = Array.isArray(joined) ? joined[0] : undefined;
  if (offer == null || typeof offer !== 'object') return null;
  return resolvePublicOfferLogo(offer as OfferLogoFields) || null;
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
        live: bucket({
          start_date: mongoose.trusted({ $lte: now }),
          end_date: mongoose.trusted({ $gte: now }),
        }),
        scheduled: bucket({ start_date: mongoose.trusted({ $gt: now }) }),
        ended: bucket({ end_date: mongoose.trusted({ $lt: now }) }),
        overlapping: bucket({
          start_date: mongoose.trusted({ $lte: to }),
          end_date: mongoose.trusted({ $gte: from }),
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
    bucket.saleAmount = sumMoneyLines([bucket.saleAmount, row.saleAmount]);
    bucket.payout = sumMoneyLines([bucket.payout, row.payout]);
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
    target.saleAmount = moneyFigure(row.totalSaleAmount);
    target.payout = moneyFigure(row.totalPayout);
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
    // resolves without module changes. Used to hold the growth_truth block for
    // 10 minutes so the dashboard poll cannot stampede the distinct queries.
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    // BE-27 (#4366): the Fee Structure the wallet prices member cashback
    // with. AdminModule registers FeeRate; a spec may leave it out, and then
    // GoGoCash's share is left out of the answer.
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {}

  private readonly logger = new Logger(DashboardService.name);

  /**
   * BE-27 (#4366): the wallet's Fee Structure, or null. Never throws: when
   * it cannot be read, GoGoCash's share is left out and the rest of the
   * dashboard still answers.
   */
  private async readWalletFee(): Promise<WalletFee | null> {
    if (!this.feeRateModel) return null;
    let raw: unknown;
    try {
      raw = await this.feeRateModel.findOne().lean().exec();
    } catch (error) {
      this.logger.warn(
        `GoGoCash's share left out: the Fee Structure read failed (${readFailure(error)})`,
      );
      return null;
    }
    const fee = walletFeeOf(raw);
    if (!fee) {
      // The reason only: the Fee Structure's values stay out of the log.
      this.logger.warn(
        raw
          ? "GoGoCash's share left out: the Fee Structure has no finite fee and Max cap"
          : "GoGoCash's share left out: there is no Fee Structure",
      );
    }
    return fee;
  }

  /**
   * BE-27 (#4366): the share rows of each window, or null when the Fee
   * Structure or the share read cannot be read. Never throws.
   */
  private async readShare(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
  ): Promise<CurrencyShareRows | null> {
    const fee = await this.readWalletFee();
    return fee ? this.readCurrencyShare(window, countrySet, fee) : null;
  }

  /**
   * BE-27 (#4366): the share rows of each window, or null. Never throws.
   * Bounded by `SHARE_READ_MAX_TIME_MS`: on a timeout or any other failure
   * the share is left out and the rest of the dashboard still answers.
   */
  private async readCurrencyShare(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
    fee: WalletFee,
  ): Promise<CurrencyShareRows | null> {
    let rows: unknown;
    try {
      rows = await this.conversionModel.aggregate(
        currencySharePipeline(window, countrySet, fee),
        { maxTimeMS: SHARE_READ_MAX_TIME_MS },
      );
    } catch (error) {
      this.logger.warn(
        `GoGoCash's share left out: the share read failed (${readFailure(error)})`,
      );
      return null;
    }
    const split = currencyShareRows(rows);
    if (!split) {
      this.logger.warn(
        "GoGoCash's share left out: the share read answered no rows",
      );
    }
    return split;
  }

  /**
   * #4965: the money waiting on member bank details, per currency, or null.
   * Never throws. Bounded by `AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS`: on a
   * timeout or any other failure the figure is left out (null, never 0 or an
   * empty list) and the rest of the dashboard still answers.
   */
  private async readAwaitingPayoutDetails(
    countrySet: AdminCountrySet,
  ): Promise<AwaitingPayoutDetailsMoney[] | null> {
    let rows: unknown;
    try {
      rows = await this.withdrawModel.aggregate(
        awaitingPayoutDetailsPipeline(countrySet),
        { maxTimeMS: AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS },
      );
    } catch (error) {
      this.logger.warn(
        `Bank-details money left out: its read failed (${readFailure(error)})`,
      );
      return null;
    }
    const lines = awaitingPayoutDetailsLines(rows);
    if (!lines) {
      this.logger.warn(
        'Bank-details money left out: its read answered rows that are not whole requests and satang',
      );
    }
    return lines;
  }

  async getStats(access: AdminGeoAccess = HQ_ACCESS) {
    refuseEmptyCountryAssignment(access);
    const userFilter = marketScopeFilter(access.countrySet) ?? {};
    const [gogocashUsers, mycashbackUsers] = await Promise.all([
      this.userModel.countDocuments(userFilter),
      this.myCashbackModel.countDocuments(),
    ]);
    return { gogocashUsers, mycashbackUsers };
  }

  async getSummary(access: AdminGeoAccess = HQ_ACCESS) {
    refuseEmptyCountryAssignment(access);
    const now = new Date();
    const [conversionRows, withdrawRows] = await Promise.all([
      this.conversionModel.aggregate([
        dashboardCommercialConversionScope(undefined, access.countrySet),
        totalsGroup(),
      ]),
      this.aggregateWithdraws(now, access.countrySet),
    ]);
    const conversions = conversionTotals(conversionRows[0]);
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

  async getInsights(
    rawRange = '30d',
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
    // BE-27 (#4366, review round 2): GoGoCash's share is read only when the
    // request asks for it (`include=share`, the Executive overview). Without
    // it this read sends exactly the reads it sent before #4366.
    { share = false }: { share?: boolean } = {},
  ) {
    // Resolved before anything is read, so a refused market costs no query.
    // Every market-scoped block below reads this set, never `access` directly.
    const countrySet = insightsCountrySet(market, access);
    const now = new Date();
    // Kicked off first so the growth queries overlap the main aggregation
    // fan-out below. Always trailing-30d from now — deliberately independent
    // of the selected range, because MAU / retention definitions are fixed
    // windows the founder signs, not chart filters. Never rejects: a growth
    // failure downgrades to an absent block, not a dead dashboard.
    const growthTruthPromise = this.resolveGrowthTruth(now);
    const window = dashboardRange(rawRange, now);
    const earliestConversionBoundary =
      window.prior?.from ?? window.current.from;
    const userMarket = marketScopeFilter(countrySet);
    const priorUserFilter = window.prior
      ? mergeMarketScope(
          { createdAt: mongoose.trusted({ $lte: window.prior.to }) },
          countrySet,
        )
      : null;
    const periodUserFilter = mergeMarketScope(
      {
        createdAt: mongoose.trusted({
          $gte: window.current.from,
          $lte: window.current.to,
        }),
      },
      countrySet,
    );
    // #3680: members who joined in the period before, for the New members
    // Up/Down line. Same length and market scope as `periodUserFilter`.
    const priorPeriodUserFilter = window.prior
      ? mergeMarketScope(
          {
            createdAt: mongoose.trusted({
              $gte: window.prior.from,
              $lte: window.prior.to,
            }),
          },
          countrySet,
        )
      : null;
    const missingCreatedAtFilter = mergeMarketScope(
      {
        $or: [
          { createdAt: mongoose.trusted({ $exists: false }) },
          { createdAt: null },
        ],
      },
      countrySet,
    );
    const priorTotals = window.prior
      ? [conversionMatch(window.prior), totalsGroup()]
      : [{ $match: { $expr: { $eq: [1, 0] } } }, totalsGroup()];
    // #3679 (D22): the money lines behind `currencyBreakdown` for the
    // period before, for the per-currency Up/Down lines. Matches nothing
    // for the All range, which has no period before.
    const priorCurrencyBreakdownStages: PipelineStage.FacetPipelineStage[] =
      window.prior
        ? [
            conversionMatch(window.prior),
            {
              $group: {
                _id: conversionCurrencyKey(),
                ...currencyMoneyAccumulators(),
              },
            },
            { $sort: { conversions: -1, _id: 1 } },
          ]
        : [{ $match: { $expr: { $eq: [1, 0] } } }];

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
      priorNewUsersInPeriod,
      shareRows,
      awaitingPayoutDetailsByCurrency,
    ] = await Promise.all([
      this.userModel.countDocuments(mergeMarketScope({}, countrySet)),
      this.myCashbackModel.countDocuments({}),
      priorUserFilter
        ? this.userModel.countDocuments(priorUserFilter)
        : Promise.resolve<number | null>(null),
      window.prior
        ? this.myCashbackModel.countDocuments({
            createdAt: mongoose.trusted({ $lte: window.prior.to }),
          })
        : Promise.resolve<number | null>(null),
      this.userModel.countDocuments(periodUserFilter),
      this.myCashbackModel.countDocuments({
        createdAt: mongoose.trusted({
          $gte: window.current.from,
          $lte: window.current.to,
        }),
      }),
      this.userModel.countDocuments(missingCreatedAtFilter),
      this.userModel.countDocuments(
        mergeMarketScope(
          { createdAt: mongoose.trusted({ $gt: now }) },
          countrySet,
        ),
      ),
      this.userModel.aggregate([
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
                  createdAt: mongoose.trusted({
                    $gte: window.current.from,
                    $lte: window.current.to,
                  }),
                },
              },
              {
                $group: {
                  _id: mongoose.trusted({
                    $dateToString: {
                      format: '%Y-%m-%d',
                      date: '$createdAt',
                      timezone: BANGKOK_TIMEZONE,
                    },
                  }),
                  users: mongoose.trusted({ $sum: 1 }),
                },
              },
              { $sort: { _id: 1 } },
            ],
            providers: [
              {
                $group: {
                  _id: mongoose.trusted({
                    $toLower: {
                      $convert: {
                        input: '$provider',
                        to: 'string',
                        onError: '',
                        onNull: '',
                      },
                    },
                  }),
                  users: mongoose.trusted({ $sum: 1 }),
                },
              },
              { $sort: { users: -1, _id: 1 } },
              { $limit: 8 },
            ],
            countries: [
              {
                $group: {
                  _id: mongoose.trusted({
                    $convert: {
                      input: '$country',
                      to: 'string',
                      onError: '',
                      onNull: '',
                    },
                  }),
                  users: mongoose.trusted({ $sum: 1 }),
                },
              },
              { $sort: { users: -1, _id: 1 } },
              { $limit: 8 },
            ],
          },
        },
      ]),
      this.conversionModel.aggregate([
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
            catalog_offer_id: 1,
            catalog_offer_source: 1,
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
                  count: mongoose.trusted({ $sum: 1 }),
                },
              },
            ],
            currencyBreakdown: [
              conversionMatch(window.current),
              {
                $group: {
                  _id: conversionCurrencyKey(),
                  ...currencyMoneyAccumulators(),
                },
              },
              { $sort: { conversions: -1, _id: 1 } },
            ],
            priorCurrencyBreakdown: priorCurrencyBreakdownStages,
            // #3679 (D22): per-currency money for each Top brands and By
            // partner row, joined to those rows by their identity.
            topOfferCurrencies: [
              conversionMatch(window.current),
              {
                $group: {
                  _id: {
                    ...topOfferGroupId(),
                    currency: conversionCurrencyKey(),
                  },
                  ...currencyMoneyAccumulators(),
                },
              },
            ],
            networkCurrencies: [
              conversionMatch(window.current),
              {
                $group: {
                  _id: {
                    networkId: networkGroupId(),
                    currency: conversionCurrencyKey(),
                  },
                  ...currencyMoneyAccumulators(),
                },
              },
            ],
            dataQuality: [
              conversionMatch(window.current),
              {
                $group: {
                  _id: null,
                  latestConversionAt: mongoose.trusted({
                    $max: '$datetime_conversion',
                  }),
                  attributedCount: mongoose.trusted({
                    $sum: {
                      $cond: [
                        { $eq: [{ $type: '$user_id' }, 'objectId'] },
                        1,
                        0,
                      ],
                    },
                  }),
                },
              },
            ],
            topOffers: [
              conversionMatch(window.current),
              {
                $group: {
                  _id: topOfferGroupId(),
                  latest: mongoose.trusted({
                    $top: {
                      sortBy: { datetime_conversion: -1, _id: -1 },
                      output: {
                        offerName: '$offer_name',
                        merchantId: '$merchant_id',
                        catalogOfferId: '$catalog_offer_id',
                        catalogOfferSource: '$catalog_offer_source',
                      },
                    },
                  }),
                  conversions: mongoose.trusted({ $sum: 1 }),
                  gmv: mongoose.trusted({
                    $sum: financiallyEligibleAmount('$sale_amount'),
                  }),
                  payout: mongoose.trusted({
                    $sum: financiallyEligibleAmount('$payout'),
                  }),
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
              topOfferLogoLookup(),
            ],
            networkBreakdown: [
              conversionMatch(window.current),
              {
                $group: {
                  _id: networkGroupId(),
                  offerIds: mongoose.trusted({
                    $addToSet: {
                      offerId: '$offer_id',
                      providerAccount: {
                        $ifNull: [
                          '$provider_account',
                          { $ifNull: ['$network_account', 'default'] },
                        ],
                      },
                    },
                  }),
                  conversions: mongoose.trusted({ $sum: 1 }),
                  gmv: mongoose.trusted({
                    $sum: financiallyEligibleAmount('$sale_amount'),
                  }),
                  payout: mongoose.trusted({
                    $sum: financiallyEligibleAmount('$payout'),
                  }),
                },
              },
              { $sort: { conversions: -1, _id: 1 } },
            ],
            timeSeries: [
              conversionMatch(window.current),
              {
                $group: {
                  _id: mongoose.trusted({
                    $dateToString: {
                      format: '%Y-%m-%d',
                      date: '$datetime_conversion',
                      timezone: BANGKOK_TIMEZONE,
                    },
                  }),
                  count: mongoose.trusted({ $sum: 1 }),
                  totalPayout: mongoose.trusted({
                    $sum: financiallyEligibleAmount('$payout'),
                  }),
                  totalSaleAmount: mongoose.trusted({
                    $sum: financiallyEligibleAmount('$sale_amount'),
                  }),
                },
              },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ]),
      this.aggregateWithdraws(now, countrySet),
      this.questModel.aggregate(
        buildQuestCountsPipeline(now, window.current.from, window.current.to),
      ),
      // First-party clicks: one click_date entry per affiliate deeplink
      // click-through. Narrow to deeplinks with an in-window click BEFORE the
      // $unwind so we never explode every historical click of every link, then
      // bucket by Asia/Bangkok calendar day to align with the conversion series.
      this.deeplinkModel.aggregate([
        {
          $match: {
            click_date: mongoose.trusted({
              $elemMatch: {
                $gte: window.current.from,
                $lte: window.current.to,
              },
            }),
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
            click_date: mongoose.trusted({
              $gte: window.current.from,
              $lte: window.current.to,
            }),
          },
        },
        {
          $facet: {
            timeSeries: [
              {
                $group: {
                  _id: mongoose.trusted({
                    $dateToString: {
                      format: '%Y-%m-%d',
                      date: '$click_date',
                      timezone: BANGKOK_TIMEZONE,
                    },
                  }),
                  clicks: mongoose.trusted({ $sum: 1 }),
                },
              },
              { $sort: { _id: 1 } },
            ],
            summary: [
              {
                $group: {
                  _id: null,
                  clicks: mongoose.trusted({ $sum: 1 }),
                  uniqueUsers: mongoose.trusted({ $addToSet: '$user_id' }),
                  latestClickAt: mongoose.trusted({ $max: '$click_date' }),
                },
              },
              {
                $project: {
                  _id: 0,
                  clicks: 1,
                  uniqueUsers: mongoose.trusted({ $size: '$uniqueUsers' }),
                  latestClickAt: 1,
                },
              },
            ],
            topOffers: [
              {
                $group: {
                  _id: {
                    source: mongoose.trusted({
                      $toLower: { $ifNull: ['$source', 'involve'] },
                    }),
                    offerId: '$offer_id',
                    merchantId: '$merchant_id',
                  },
                  clicks: mongoose.trusted({ $sum: 1 }),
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
                        offerName: mongoose.trusted({
                          $ifNull: ['$offer_name_display', '$offer_name'],
                        }),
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
                  offerName: mongoose.trusted({
                    $ifNull: [
                      { $arrayElemAt: ['$offer.offerName', 0] },
                      'Unknown offer',
                    ],
                  }),
                },
              },
            ],
          },
        },
      ]),
      this.offerModel.aggregate([
        {
          $facet: {
            health: [
              {
                $group: {
                  _id: null,
                  total: mongoose.trusted({ $sum: 1 }),
                  live: mongoose.trusted({
                    $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
                  }),
                  disabled: mongoose.trusted({
                    $sum: { $cond: [{ $eq: ['$disabled', true] }, 1, 0] },
                  }),
                  missingBanner: mongoose.trusted({
                    $sum: {
                      $cond: [
                        {
                          $and: [
                            { $ne: ['$disabled', true] },
                            {
                              $eq: [
                                { $strLenCP: { $ifNull: ['$banner', ''] } },
                                0,
                              ],
                            },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  }),
                  missingTrackingLink: mongoose.trusted({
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
                  }),
                  missingCommission: mongoose.trusted({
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
                  }),
                  // #1835 numerator and denominator, deliberately adjacent and
                  // deliberately sharing one predicate. Reported as a pair so
                  // the surface can print "187 of 187" from two measured
                  // numbers rather than one number beside a hardcoded total —
                  // which is how the same tile would keep claiming 187 after
                  // the catalogue grew.
                  mintableOffers: mongoose.trusted({
                    $sum: { $cond: [ACTIVE_OFFER_MATCH_EXPR, 1, 0] },
                  }),
                  missingMerchantDomains: mongoose.trusted({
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
                  }),
                },
              },
            ],
            sources: [
              {
                $group: {
                  _id: mongoose.trusted({
                    $toLower: { $ifNull: ['$source', 'involve'] },
                  }),
                  total: mongoose.trusted({ $sum: 1 }),
                  live: mongoose.trusted({
                    $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
                  }),
                },
              },
              { $sort: { live: -1, _id: 1 } },
            ],
            categories: [
              {
                $group: {
                  _id: mongoose.trusted({
                    $ifNull: ['$categories', 'Uncategorized'],
                  }),
                  total: mongoose.trusted({ $sum: 1 }),
                  live: mongoose.trusted({
                    $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
                  }),
                },
              },
              { $sort: { live: -1, _id: 1 } },
              { $limit: 8 },
            ],
            media: [
              { $match: { disabled: mongoose.trusted({ $ne: true }) } },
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
      ]),
      this.favoriteOfferModel.aggregate([
        {
          $match: {
            createdAt: mongoose.trusted({
              $gte: window.current.from,
              $lte: window.current.to,
            }),
          },
        },
        {
          $group: {
            _id: '$offer_id',
            favorites: mongoose.trusted({ $sum: 1 }),
          },
        },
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
            offerName: mongoose.trusted({
              $ifNull: [
                { $arrayElemAt: ['$offer.offer_name_display', 0] },
                {
                  $ifNull: [
                    { $arrayElemAt: ['$offer.offer_name', 0] },
                    'Unknown offer',
                  ],
                },
              ],
            }),
          },
        },
      ]),
      this.pointModel.aggregate([
        {
          $match: {
            createdAt: mongoose.trusted({
              $gte: window.current.from,
              $lte: window.current.to,
            }),
          },
        },
        {
          $project: {
            createdAt: 1,
            action: 1,
            point: 1,
            type: 1,
            user_id: 1,
            category: mongoose.trusted({
              $switch: {
                branches: [
                  {
                    // #3100 slice 3: a balance-only purchase credit is still a purchase.
                    case: { $in: ['$action', [...PURCHASE_CREDIT_ACTIONS]] },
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
            }),
          },
        },
        {
          $facet: {
            summary: [
              { $match: { type: 'add' } },
              {
                $group: {
                  _id: null,
                  events: mongoose.trusted({ $sum: 1 }),
                  pointsIssued: mongoose.trusted({
                    $sum: numericMongoField('$point'),
                  }),
                  uniqueEarners: mongoose.trusted({ $addToSet: '$user_id' }),
                },
              },
              {
                $project: {
                  _id: 0,
                  events: 1,
                  pointsIssued: 1,
                  uniqueEarners: mongoose.trusted({ $size: '$uniqueEarners' }),
                },
              },
            ],
            byCategory: [
              { $match: { type: 'add' } },
              {
                $group: {
                  _id: '$category',
                  events: mongoose.trusted({ $sum: 1 }),
                  pointsIssued: mongoose.trusted({
                    $sum: numericMongoField('$point'),
                  }),
                },
              },
              { $sort: { events: -1, _id: 1 } },
            ],
            revoked: [
              { $match: { type: 'remove' } },
              {
                $group: {
                  _id: null,
                  events: mongoose.trusted({ $sum: 1 }),
                  points: mongoose.trusted({
                    $sum: numericMongoField('$point'),
                  }),
                },
              },
            ],
          },
        },
      ]),
      priorPeriodUserFilter
        ? this.userModel.countDocuments(priorPeriodUserFilter)
        : Promise.resolve<number | null>(null),
      // BE-27 (#4366): GoGoCash's share, only when asked for: the Fee
      // Structure read, then the share's own bounded read, both beside the
      // reads above and sent after them, so those are sent as written.
      share
        ? this.readShare(window, countrySet)
        : Promise.resolve<CurrencyShareRows | null>(null),
      // #4965: the requests waiting on member bank details and their money,
      // every currency, in a bounded read of its own sent after the others.
      // Like the withdrawal queue, it ignores `range`.
      this.readAwaitingPayoutDetails(countrySet),
    ]);

    const facets = (conversionRows[0] ?? {}) as RawConversionFacets;
    const userGrowthFacet = (userGrowthRows[0] ?? {}) as Record<
      string,
      unknown[]
    >;
    const clickFacet = (clickFacetRows[0] ?? {}) as Record<string, unknown[]>;
    const offerFacet = (offerFacetRows[0] ?? {}) as Record<string, unknown[]>;
    const pointFacet = (pointFacetRows[0] ?? {}) as Record<string, unknown[]>;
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

    const conversionsByStatus: Record<string, number> = {};
    for (const raw of facets.byStatus ?? []) {
      const row = raw as Record<string, unknown>;
      const status = String(row._id ?? 'unknown');
      conversionsByStatus[status] = finiteNumber(row.count);
    }

    const approvedConversionCount =
      finiteNumber(conversionsByStatus.approved) +
      finiteNumber(conversionsByStatus.paid);
    const pendingConversionCount =
      finiteNumber(conversionsByStatus.pending) +
      finiteNumber(conversionsByStatus['yet to consume']);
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

    // BE-27 (#4366): the share rides on these lines only when it was read.
    const shareDropped: string[] = [];
    const currencyBreakdown = periodMoneyLines(
      facets.currencyBreakdown,
      shareRows?.current ?? null,
      'this period',
      shareDropped,
    );
    // #3679: null for the All range, which has no period before.
    const priorCurrencyBreakdown = window.prior
      ? periodMoneyLines(
          facets.priorCurrencyBreakdown,
          shareRows?.prior ?? null,
          'period before',
          shareDropped,
        )
      : null;
    if (shareDropped.length > 0) {
      this.logger.warn(
        `GoGoCash's share left out on ${shareDropped.length} line(s): ${shareDropped.join(', ')}`,
      );
    }
    const topOfferMoney = currencyMoneyByRow(
      facets.topOfferCurrencies,
      topOfferKey,
    );
    const networkMoney = currencyMoneyByRow(facets.networkCurrencies, (id) =>
      networkKey(id.networkId),
    );

    const growth = {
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

    const offerHealth = (offerFacet.health?.[0] ?? {}) as Record<
      string,
      unknown
    >;
    const missingPublicLogos = (offerFacet.media ?? []).filter(
      (raw) =>
        !resolvePublicOfferLogo(
          raw as Parameters<typeof resolvePublicOfferLogo>[0],
        ),
    ).length;
    const catalogHealth = {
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

    const rewardSummary = (pointFacet.summary?.[0] ?? {}) as Record<
      string,
      unknown
    >;
    const revokedSummary = (pointFacet.revoked?.[0] ?? {}) as Record<
      string,
      unknown
    >;
    const rewards = {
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

    const intent = {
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

    const topOffers = (facets.topOffers ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      const id = (row._id ?? {}) as Record<string, unknown>;
      const latest = (row.latest ?? {}) as Record<string, unknown>;
      return {
        offerId: finiteNumber(id.offerId),
        offerName: String(latest.offerName ?? 'Unknown offer'),
        merchantId: finiteNumber(latest.merchantId),
        networkId: String(id.networkId ?? 'involve'),
        providerAccount: String(id.providerAccount ?? 'default'),
        logoUrl: topOfferLogoUrl(row.offer),
        conversions: finiteNumber(row.conversions),
        gmv: moneyFigure(row.gmv),
        payout: moneyFigure(row.payout),
        currency: DASHBOARD_CURRENCY,
        moneyByCurrency: topOfferMoney.get(topOfferKey(id)) ?? [],
      };
    });

    const networkBreakdown = (facets.networkBreakdown ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      const networkId = String(row._id ?? 'unknown');
      return {
        networkId,
        networkName: networkName(networkId),
        offersCount: Array.isArray(row.offerIds) ? row.offerIds.length : 0,
        conversions: finiteNumber(row.conversions),
        gmv: moneyFigure(row.gmv),
        payout: moneyFigure(row.payout),
        currency: DASHBOARD_CURRENCY,
        moneyByCurrency: networkMoney.get(networkKey(row._id)) ?? [],
      };
    });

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
    const unknownConversionCount = Object.entries(conversionsByStatus).reduce(
      (total, [status, count]) =>
        KNOWN_CONVERSION_STATUSES.has(status) ? total : total + count,
      0,
    );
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

    const attributionCoveragePct = percentage(attributedCount, current.count);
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
    const dataQuality = {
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
        // null for the All range, which has no period before it.
        priorNewUsersInPeriod,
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
      priorCurrencyBreakdown,
      intent,
      rewards,
      catalogHealth,
      withdrawQueue,
      awaitingPayoutDetailsByCurrency,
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
      this.userModel.countDocuments({
        disabled: mongoose.trusted({ $ne: true }),
      }),
      // D30 cohort: users created 30-37 days ago (7-day cohort), by _id.
      this.userModel.distinct('_id', {
        createdAt: mongoose.trusted({
          $gte: windows.d30Cohort.from,
          $lt: windows.d30Cohort.to,
        }),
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
      createdAt: mongoose.trusted({ $gte: window.from, $lte: window.to }),
    };
    return Promise.all([
      // Proposed text said `createdAt` only; a click on a previously minted
      // link also counts so MAU is a structural superset of monthly_shoppers.
      // Flagged for founder sign-off in ./growth-truth.ts.
      this.deeplinkModel.distinct('user_id', {
        $or: [
          createdInWindow,
          {
            click_date: mongoose.trusted({
              $elemMatch: { $gte: window.from, $lte: window.to },
            }),
          },
        ],
      }),
      // Any attributed conversion is activity — quest payouts included.
      this.conversionModel.distinct('user_id', {
        datetime_conversion: mongoose.trusted({
          $gte: window.from,
          $lte: window.to,
        }),
        user_id: mongoose.trusted({ $type: 'objectId' }),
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
        click_date: mongoose.trusted({
          $elemMatch: { $gte: window.from, $lte: window.to },
        }),
      }),
      this.conversionModel.distinct('user_id', {
        datetime_conversion: mongoose.trusted({
          $gte: window.from,
          $lte: window.to,
        }),
        user_id: mongoose.trusted({ $type: 'objectId' }),
        quest_synthetic_reward: mongoose.trusted({ $ne: true }),
        offer_name: mongoose.trusted({ $ne: 'reward_conversion_quest' }),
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
          _id: mongoose.trusted({
            $toLower: { $ifNull: ['$status', 'unknown'] },
          }),
          count: mongoose.trusted({ $sum: 1 }),
          // #3106: each withdrawal is cut to 2 decimals before it is added; the
          // fee line is the cut total less the cut net, in whole satang.
          totalAmount: mongoose.trusted({ $sum: moneyLine('$amount_total') }),
          netAmount: mongoose.trusted({ $sum: moneyLine('$amount_net') }),
          feeAmount: mongoose.trusted({
            $sum: {
              $let: {
                vars: {
                  feeSatang: {
                    $subtract: [
                      cutMoneyToMinorExpression(
                        numericMongoField('$amount_total'),
                      ),
                      cutMoneyToMinorExpression(
                        numericMongoField('$amount_net'),
                      ),
                    ],
                  },
                },
                in: {
                  $cond: [
                    { $gt: ['$$feeSatang', 0] },
                    { $divide: ['$$feeSatang', 100] },
                    0,
                  ],
                },
              },
            },
          }),
          oldestAt: mongoose.trusted({ $min: '$createdAt' }),
          newestAt: mongoose.trusted({ $max: '$createdAt' }),
          pendingUnder24h: mongoose.trusted({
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
          }),
          pending24To48h: mongoose.trusted({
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
          }),
          pendingOver48h: mongoose.trusted({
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
          }),
        },
      },
    ]);
  }
}
