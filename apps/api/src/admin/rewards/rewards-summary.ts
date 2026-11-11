import mongoose from 'mongoose';
import type {
  AdminV2MoneyTotal,
  AdminV2RewardsSummary,
  AdminV2RewardsSummaryItem,
  AdminV2SummaryResponse,
} from '@gogocash/contracts';
import type { PipelineStage } from 'mongoose';

import { QUARANTINE_STATUS } from 'src/involve/postback-attribution';
import { cutMoneyToMinorExpression } from 'src/withdraw/cut-money';
import {
  marketScopeFilter,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import {
  REWARD_CONVERSION_OFFER_NAME,
  REWARD_KINDS,
  isRewardKind,
  type RewardKind,
} from './reward-record';

/**
 * #4177: the totals above the Rewards and compensation list,
 * `GET /admin/rewards/summary`.
 *
 * The rows are the ones `GET /admin/rewards` lists (`listHistory` in
 * rewards.service.ts): `walletadjustments` credits that are not #3107 partner
 * restore lines, and `reward_conversion_quest` conversions, with the same type
 * rules and currency defaults (rewards-summary.spec.ts pins the two together).
 * Only this Bangkok calendar year is read. Each reward is cut to whole satang
 * (or cents) before it is added (#3106), so every total is a sum of whole
 * minor units and the four types add up to the period exactly.
 *
 * Type figures are this month and this year, never all time: the design's
 * type frames show this month ("N rewards this month") and the year frame's
 * bar splits the year (Rewards.dc.html, approved 15 Oct 2026). Members are
 * counted inside the aggregation; no id or name leaves it.
 */

/** A bounded read, like the other admin aggregates (`CLAIM_READ_MAX_TIME_MS`). */
export const REWARD_SUMMARY_MAX_TIME_MS = 5_000;

/** Thailand has no daylight saving time: Bangkok is always UTC+7. */
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/** `@Schema({ collection })` of Conversion and the default for User. */
const CONVERSIONS_COLLECTION = 'conversions';
const USERS_COLLECTION = 'users';

type SummaryKind = RewardKind | 'untyped';

export type RewardSummaryPeriods = {
  monthStart: Date;
  nextMonthStart: Date;
  yearStart: Date;
  nextYearStart: Date;
};

/** The Bangkok calendar month and year that `now` falls in, as instants. */
export function bangkokRewardPeriods(now: Date): RewardSummaryPeriods {
  const bangkok = new Date(now.getTime() + BANGKOK_UTC_OFFSET_MS);
  const year = bangkok.getUTCFullYear();
  const month = bangkok.getUTCMonth();
  const startOf = (y: number, m: number) =>
    new Date(Date.UTC(y, m, 1) - BANGKOK_UTC_OFFSET_MS);
  return {
    monthStart: startOf(year, month),
    nextMonthStart: startOf(year, month + 1),
    yearStart: startOf(year, 0),
    nextYearStart: startOf(year + 1, 0),
  };
}

const trimmedLower = (path: string) =>
  mongoose.trusted({
    $toLower: { $trim: { input: { $ifNull: [path, ''] } } },
  });

/** A stored amount as a number; missing or unreadable counts as 0, as on the dashboard. */
const numeric = (path: string) =>
  mongoose.trusted({
    $convert: { input: path, to: 'double', onError: 0, onNull: 0 },
  });

/** `listHistory`'s rule: the stored type, else the old Giveaway or Reward preset. */
const ADJUSTMENT_REWARD_KIND = mongoose.trusted({
  $switch: {
    branches: [
      {
        case: { $in: ['$reward_kind', [...REWARD_KINDS]] },
        then: '$reward_kind',
      },
      {
        case: { $eq: [trimmedLower('$reason'), 'giveaway'] },
        then: 'giveaway',
      },
      {
        case: { $eq: [trimmedLower('$reason'), 'reward'] },
        then: 'prize',
      },
    ],
    default: null,
  },
});

/** `listHistory`'s rule: a quest-linked conversion is a prize. */
const CONVERSION_REWARD_KIND = mongoose.trusted({
  $cond: [
    { $gt: [{ $strLenCP: { $ifNull: ['$adv_sub3', ''] } }, 0] },
    'prize',
    null,
  ],
});

/**
 * One aggregate: this year's rows from both collections, the admin's market
 * scope, then per currency the month and year figures by type (`kinds`) and
 * the distinct members (`members`, sizes only).
 */
export function rewardsSummaryPipeline(
  periods: RewardSummaryPeriods,
  countrySet: AdminCountrySet,
): PipelineStage[] {
  const thisYear = mongoose.trusted({
    $gte: periods.yearStart,
    $lt: periods.nextYearStart,
  });
  const scope = marketScopeFilter(countrySet);
  // Same market rule as `listHistory`, read from the member; the member
  // document is dropped before anything is counted.
  const scopeStages: PipelineStage[] = scope
    ? [
        {
          $lookup: {
            from: USERS_COLLECTION,
            localField: 'user_id',
            foreignField: '_id',
            as: 'member',
          },
        },
        { $unwind: { path: '$member', preserveNullAndEmptyArrays: true } },
        { $match: { 'member.market': scope.market } },
        { $unset: 'member' },
      ]
    : [];
  return [
    {
      $match: {
        type: 'credit',
        partner_reversal: mongoose.trusted({ $exists: false }),
        createdAt: thisYear,
      },
    },
    {
      $project: {
        _id: 0,
        user_id: 1,
        given_at: '$createdAt',
        currency: mongoose.trusted({ $ifNull: ['$currency', 'USD'] }),
        minor: cutMoneyToMinorExpression(numeric('$amount')),
        reward_kind: ADJUSTMENT_REWARD_KIND,
      },
    },
    {
      $unionWith: {
        coll: CONVERSIONS_COLLECTION,
        pipeline: [
          {
            $match: {
              offer_name: REWARD_CONVERSION_OFFER_NAME,
              // As in listHistory: a quarantined feed row is not a reward.
              conversion_status: mongoose.trusted({ $ne: QUARANTINE_STATUS }),
              datetime_conversion: thisYear,
            },
          },
          {
            $project: {
              _id: 0,
              user_id: 1,
              given_at: '$datetime_conversion',
              currency: mongoose.trusted({ $ifNull: ['$currency', 'THB'] }),
              minor: cutMoneyToMinorExpression(numeric('$payout')),
              reward_kind: CONVERSION_REWARD_KIND,
            },
          },
        ],
      },
    },
    ...scopeStages,
    {
      $set: {
        kind: mongoose.trusted({ $ifNull: ['$reward_kind', 'untyped'] }),
        // #4177 review L2: group members per ISO code, not per stored spelling.
        currency: mongoose.trusted({ $toUpper: '$currency' }),
        in_month: {
          $and: [
            { $gte: ['$given_at', periods.monthStart] },
            { $lt: ['$given_at', periods.nextMonthStart] },
          ],
        },
      },
    },
    {
      $facet: {
        kinds: [
          {
            $group: {
              _id: { currency: '$currency', kind: '$kind' },
              month_count: mongoose.trusted({
                $sum: { $cond: ['$in_month', 1, 0] },
              }),
              month_minor: mongoose.trusted({
                $sum: { $cond: ['$in_month', '$minor', 0] },
              }),
              year_count: mongoose.trusted({ $sum: 1 }),
              year_minor: mongoose.trusted({ $sum: '$minor' }),
            },
          },
        ],
        members: [
          {
            $group: {
              _id: '$currency',
              month: mongoose.trusted({
                $addToSet: {
                  $cond: ['$in_month', { $ifNull: ['$user_id', null] }, null],
                },
              }),
              year: mongoose.trusted({
                $addToSet: { $ifNull: ['$user_id', null] },
              }),
            },
          },
          {
            $project: {
              month: mongoose.trusted({
                $size: { $setDifference: ['$month', [null]] },
              }),
              year: mongoose.trusted({
                $size: { $setDifference: ['$year', [null]] },
              }),
            },
          },
        ],
      },
    },
  ];
}

export type RewardsSummaryFacet = {
  kinds?: Array<{
    _id?: { currency?: unknown; kind?: unknown };
    month_count?: unknown;
    month_minor?: unknown;
    year_count?: unknown;
    year_minor?: unknown;
  }>;
  members?: Array<{ _id?: unknown; month?: unknown; year?: unknown }>;
};

export type RewardsSummaryResponse =
  AdminV2SummaryResponse<AdminV2RewardsSummary>;

type Figure = { count: number; minor: number };
type PeriodFigures = {
  all: Figure;
  members: number;
  kinds: Record<SummaryKind, Figure>;
};
type CurrencyFigures = { month: PeriodFigures; year: PeriodFigures };

const noFigure = (): Figure => ({ count: 0, minor: 0 });

const emptyPeriod = (): PeriodFigures => ({
  all: noFigure(),
  members: 0,
  kinds: {
    prize: noFigure(),
    giveaway: noFigure(),
    compensation: noFigure(),
    untyped: noFigure(),
  },
});

/** A count or a minor-unit sum from the aggregate, as a whole number. */
const whole = (value: unknown) => Math.trunc(Number(value) || 0);

/** The list's currency rule (`listHistory`): upper case, THB when blank. */
const currencyCode = (value: unknown) => String(value || 'THB').toUpperCase();

function add(
  period: PeriodFigures,
  kind: SummaryKind,
  count: number,
  minor: number,
) {
  period.all.count += count;
  period.all.minor += minor;
  period.kinds[kind].count += count;
  period.kinds[kind].minor += minor;
}

function toItem(
  figures: CurrencyFigures,
  currency: string,
): AdminV2RewardsSummaryItem {
  // Whole minor units divided once: the `cutMoney2` value of the total.
  const money = (minor: number): AdminV2MoneyTotal => ({
    amount: minor / 100,
    currency,
  });
  const { month, year } = figures;
  return {
    counts: {
      given_this_month: month.all.count,
      given_this_year: year.all.count,
      members_this_month: month.members,
      members_this_year: year.members,
      prize_this_month: month.kinds.prize.count,
      giveaway_this_month: month.kinds.giveaway.count,
      compensation_this_month: month.kinds.compensation.count,
      untyped_this_month: month.kinds.untyped.count,
      prize_this_year: year.kinds.prize.count,
      giveaway_this_year: year.kinds.giveaway.count,
      compensation_this_year: year.kinds.compensation.count,
      untyped_this_year: year.kinds.untyped.count,
    },
    totals: {
      given_this_month: money(month.all.minor),
      given_this_year: money(year.all.minor),
      prize_this_month: money(month.kinds.prize.minor),
      giveaway_this_month: money(month.kinds.giveaway.minor),
      compensation_this_month: money(month.kinds.compensation.minor),
      untyped_this_month: money(month.kinds.untyped.minor),
      prize_this_year: money(year.kinds.prize.minor),
      giveaway_this_year: money(year.kinds.giveaway.minor),
      compensation_this_year: money(year.kinds.compensation.minor),
      untyped_this_year: money(year.kinds.untyped.minor),
    },
  };
}

/** The response, with THB always listed (zeros when nothing was given). */
export function rewardsSummaryFromFacet(
  facet: RewardsSummaryFacet | undefined,
  asOf: Date,
): RewardsSummaryResponse {
  const byCurrency = new Map<string, CurrencyFigures>();
  const figuresFor = (value: unknown) => {
    const code = currencyCode(value);
    let figures = byCurrency.get(code);
    if (!figures) {
      figures = { month: emptyPeriod(), year: emptyPeriod() };
      byCurrency.set(code, figures);
    }
    return figures;
  };
  // THB is the frames' currency: always answered, with zeros when empty.
  figuresFor('THB');
  for (const row of facet?.kinds ?? []) {
    const figures = figuresFor(row._id?.currency);
    const stored = row._id?.kind;
    const kind: SummaryKind = isRewardKind(stored) ? stored : 'untyped';
    add(figures.month, kind, whole(row.month_count), whole(row.month_minor));
    add(figures.year, kind, whole(row.year_count), whole(row.year_minor));
  }
  for (const row of facet?.members ?? []) {
    const figures = figuresFor(row._id);
    figures.month.members += whole(row.month);
    figures.year.members += whole(row.year);
  }
  const items: Record<string, AdminV2RewardsSummaryItem> = {};
  for (const code of [...byCurrency.keys()].sort()) {
    items[code] = toItem(byCurrency.get(code), code);
  }
  return {
    summary: { counts: {}, totals: {}, items, asOf: asOf.toISOString() },
  };
}
