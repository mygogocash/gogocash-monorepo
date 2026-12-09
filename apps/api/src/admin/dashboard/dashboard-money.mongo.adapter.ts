import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES } from '@gogocash/contracts';
import { Model, type PipelineStage } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import {
  cutMoney2Expression,
  cutMoneyToMinorExpression,
} from 'src/withdraw/cut-money';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { UPSIZE_MAX_CAP_FIELDS } from 'src/withdraw/upsize-max-cap';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { notSelfVoidedMongoFilter } from 'src/withdraw/withdraw-dual-payout';
import { AWAITING_PAYOUT_DETAILS } from 'src/withdraw/withdraw-status';
import {
  mergeMarketScope,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import {
  DASHBOARD_CURRENCY,
  DashboardMoneyPort,
  FINANCIAL_INCLUDED_STATUSES,
  type AwaitingPayoutDetailsRow,
  type ConversionInsights,
  type ConversionTotalsRow,
  type CurrencyShareRow,
  type StoredWalletFee,
  type WalletFee,
  type WithdrawalStatusRow,
} from './dashboard-money.port';
import { PostgresDashboardMoneyAdapter } from './dashboard-money.postgres.adapter';
import {
  BANGKOK_TIMEZONE,
  MS_DAY,
  type DashboardRangeWindow,
} from './dashboard-range';

/*
 * The MongoDB side of `DashboardMoneyPort` (#6402 Part 11). Every pipeline,
 * stage builder and bound below is the text `DashboardService` held before
 * the move, moved whole; every read sends the query the service sent, call
 * for call, with its options and key order unchanged.
 */

// The dashboard's points read (#6402 Part 11b) still builds with it.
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

function dashboardCommercialConversionScope(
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
        // mints its own bucket: the exact split this expression removes.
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

/**
 * #3106: one stored amount as a dashboard money line, cut to 2 decimals before
 * any `$sum` adds it, so a total is the sum of cut lines.
 */
function moneyLine(field: string) {
  return cutMoney2Expression(numericMongoField(field));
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
      moneyLine(field),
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
      moneyLine(field),
      0,
    ],
  };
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
    conversions: { $sum: 1 },
    gmv: { $sum: nativeFinanciallyEligibleAmount('$sale_amount') },
    payout: { $sum: nativeFinanciallyEligibleAmount('$payout') },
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
    networkId: { $toLower: { $ifNull: ['$source', 'involve'] } },
    providerAccount: {
      $ifNull: [
        '$provider_account',
        { $ifNull: ['$network_account', 'default'] },
      ],
    },
    offerId: '$offer_id',
  };
}

/** The By partner row identity (#3679, as `topOfferGroupId`). */
function networkGroupId() {
  return { $toLower: { $ifNull: ['$source', 'involve'] } };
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
          input: {
            $cond: [
              { $eq: [{ $type: '$aff_sub1' }, 'string'] },
              '$aff_sub1',
              '',
            ],
          },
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
  return {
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
  };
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
                { datetime_conversion: { $gte: window.current.from } },
                { datetime_conversion: { $lte: window.prior.to } },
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
            ? {
                $cond: [
                  { $gte: ['$datetime_conversion', window.current.from] },
                  'current',
                  'prior',
                ],
              }
            : 'current',
          currency: conversionCurrencyKey(),
        },
        commission: {
          $sum: cutMoneyToMinorExpression(numericMongoField('$payout')),
        },
        memberCashback: { $sum: walletCashbackMinor() },
      },
    },
  ];
}

/**
 * #4965: how long the read of the money waiting on member bank details may
 * run on the database. It is a read of its own beside the others, as the
 * share read is: past the bound MongoDB stops it, and the answer carries
 * `awaitingPayoutDetailsByCurrency: null` while every other block answers.
 */
const AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS = 3_000;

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
        count: { $sum: 1 },
        minor: {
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
        },
      },
    },
    { $sort: { count: -1, _id: 1 } },
  ];
}

function totalsGroup() {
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
  return {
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
  };
}

/** A stored Fee Structure value as the port reads it: a number, else null. */
function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

/**
 * The money reads the dashboard sent before #6402 Part 11. Every read but
 * `walletFee` returns the model's own aggregate unsent, as the service held
 * it in its lists: nothing is sent until it is awaited, and a model that
 * throws while building it throws here at once.
 */
@Injectable()
export class MongoDashboardMoneyAdapter extends DashboardMoneyPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    // BE-27 (#4366): the Fee Structure the wallet prices member cashback
    // with. AdminModule registers FeeRate; a spec may leave it out, and then
    // `walletFee` reads nothing.
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {
    super();
  }

  async walletFee(): Promise<StoredWalletFee | null | undefined> {
    if (!this.feeRateModel) return undefined;
    const raw = await this.feeRateModel.findOne().lean().exec();
    if (!raw) return null;
    return {
      system: numberOrNull(raw.system),
      max_cap: numberOrNull(raw.max_cap),
    };
  }

  conversionTotals(
    countrySet: AdminCountrySet,
  ): Promise<ConversionTotalsRow[]> {
    return this.conversionModel.aggregate<ConversionTotalsRow>([
      dashboardCommercialConversionScope(undefined, countrySet),
      totalsGroup(),
    ]);
  }

  conversionInsights(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
  ): Promise<ConversionInsights[]> {
    const earliestConversionBoundary =
      window.prior?.from ?? window.current.from;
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
    return this.conversionModel.aggregate<ConversionInsights>([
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
                count: { $sum: 1 },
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
                _id: topOfferGroupId(),
                latest: {
                  $top: {
                    sortBy: { datetime_conversion: -1, _id: -1 },
                    output: {
                      offerName: '$offer_name',
                      merchantId: '$merchant_id',
                      catalogOfferId: '$catalog_offer_id',
                      catalogOfferSource: '$catalog_offer_source',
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
            topOfferLogoLookup(),
          ],
          networkBreakdown: [
            conversionMatch(window.current),
            {
              $group: {
                _id: networkGroupId(),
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
    ]);
  }

  withdrawalsByStatus(
    now: Date,
    countrySet: AdminCountrySet,
  ): Promise<WithdrawalStatusRow[]> {
    const oneDayAgo = new Date(now.getTime() - MS_DAY);
    const twoDaysAgo = new Date(now.getTime() - 2 * MS_DAY);
    return this.withdrawModel.aggregate<WithdrawalStatusRow>([
      {
        $match: mergeMarketScope({ currency: DASHBOARD_CURRENCY }, countrySet),
      },
      {
        $group: {
          _id: { $toLower: { $ifNull: ['$status', 'unknown'] } },
          count: { $sum: 1 },
          // #3106: each withdrawal is cut to 2 decimals before it is added; the
          // fee line is the cut total less the cut net, in whole satang.
          totalAmount: { $sum: moneyLine('$amount_total') },
          netAmount: { $sum: moneyLine('$amount_net') },
          feeAmount: {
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

  awaitingPayoutDetails(
    countrySet: AdminCountrySet,
  ): Promise<AwaitingPayoutDetailsRow[]> {
    return this.withdrawModel.aggregate<AwaitingPayoutDetailsRow>(
      awaitingPayoutDetailsPipeline(countrySet),
      { maxTimeMS: AWAITING_PAYOUT_DETAILS_READ_MAX_TIME_MS },
    );
  }

  currencyShare(
    window: DashboardRangeWindow,
    countrySet: AdminCountrySet,
    fee: WalletFee,
  ): Promise<CurrencyShareRow[]> {
    return this.conversionModel.aggregate<CurrencyShareRow>(
      currencySharePipeline(window, countrySet, fee),
      { maxTimeMS: SHARE_READ_MAX_TIME_MS },
    );
  }
}

/** The provider for `DashboardMoneyPort`, switched via `DATA_STORE` for `AdminModule`. */
export const DASHBOARD_MONEY_PORT_PROVIDER: Provider = {
  provide: DashboardMoneyPort,
  useFactory: (
    pool: Pool | undefined,
    conversionModel?: Model<Conversion>,
    withdrawModel?: Model<Withdraw>,
    feeRateModel?: Model<FeeRate>,
  ) => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresDashboardMoneyAdapter(pool);
    }
    return new MongoDashboardMoneyAdapter(
      conversionModel!,
      withdrawModel!,
      feeRateModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};
