import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { PostgresRewardsReadAdapter } from './rewards-read.postgres.adapter';
import type { Model, PipelineStage } from 'mongoose';
import { Types } from 'mongoose';

import { ADMIN_V2_REWARD_ROW_STATUSES } from '@gogocash/contracts';

import { QUARANTINE_STATUS } from 'src/involve/postback-attribution';
import { User } from 'src/user/schemas/user.schema';
import {
  marketScopeFilter,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  REWARDS_READ_MAX_TIME_MS,
  rewardGiverStages,
  rewardSearchStage,
} from './reward-history-filters';
import { REWARD_CONVERSION_OFFER_NAME, REWARD_KINDS } from './reward-record';
import {
  RewardsReadPort,
  type RewardGiverRow,
  type RewardHistoryPage,
  type RewardHistoryPageQuery,
} from './rewards-read.port';
import {
  REWARD_SUMMARY_MAX_TIME_MS,
  rewardsSummaryPipeline,
  type RewardSummaryPeriods,
  type RewardsSummaryFacet,
} from './rewards-summary';

/** `@Schema({ collection })` of Conversion and the default for User. */
const CONVERSIONS_COLLECTION = 'conversions';
const USERS_COLLECTION = 'users';
/** #3504 S2b: ScheduledReward's `@Schema({ collection })`, the later payouts. */
const SCHEDULED_REWARDS_COLLECTION = 'scheduled_rewards';
/** The payout states a list row shows; a paid payout is listed as its record. */
const UNPAID_PAYOUT_STATUSES = ADMIN_V2_REWARD_ROW_STATUSES.filter(
  (status) => status !== 'given',
);
/** Matches nothing: a list of payouts alone reads no record or conversion. */
const NO_ROWS = { _id: { $in: [] } };

/**
 * #6405 Part 15c: the MongoDB side of `RewardsReadPort`, the only place the
 * rewards reads reach the WalletAdjustment and User models. Each method sends
 * the query `RewardsService` sent on main, call for call: the same pipeline,
 * `maxTimeMS`, `lean` and `exec`. The User read is the rewards module's own
 * (#6402 question 2, option A).
 */
@Injectable()
export class MongoRewardsReadAdapter extends RewardsReadPort {
  constructor(
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {
    super();
  }

  async rewardsSummary(
    periods: RewardSummaryPeriods,
    countrySet: AdminCountrySet,
  ): Promise<RewardsSummaryFacet | undefined> {
    const [facet] = (await this.walletAdjustmentModel
      .aggregate(rewardsSummaryPipeline(periods, countrySet), {
        maxTimeMS: REWARD_SUMMARY_MAX_TIME_MS,
      })
      .exec()) as RewardsSummaryFacet[];
    return facet;
  }

  async findMemberForScope(
    memberId: string,
  ): Promise<Record<string, unknown> | null> {
    const member: unknown = await this.userModel
      .findById(memberId)
      .lean()
      .exec();
    return member as Record<string, unknown> | null;
  }

  async rewardHistoryPage(
    query: RewardHistoryPageQuery,
  ): Promise<RewardHistoryPage> {
    const { status, page, limit, kind, memberId, giverId, search } = query;
    const range = query.range && {
      ...(query.range.from ? { $gte: query.range.from } : {}),
      ...(query.range.to ? { $lte: query.range.to } : {}),
    };

    // #3107 D3-B: a partner restore line is a credit but not a reward.
    const adjustmentMatch: Record<string, unknown> = {
      type: 'credit',
      partner_reversal: { $exists: false },
    };
    const conversionMatch: Record<string, unknown> = {
      offer_name: REWARD_CONVERSION_OFFER_NAME,
      // #4177 review L1: a postback that names the reward is quarantined and
      // keeps the name (postback-attribution.ts). Held money is not a reward.
      conversion_status: { $ne: QUARANTINE_STATUS },
    };
    if (memberId) {
      adjustmentMatch.user_id = new Types.ObjectId(memberId);
      conversionMatch.user_id = new Types.ObjectId(memberId);
    }
    // #4178: each shape's own admin ID. Old conversions that kept none never
    // match; their Given by is not recorded either.
    if (giverId) {
      adjustmentMatch.admin_id = giverId;
      conversionMatch.reward_idempotency_actor_id = giverId;
    }
    if (range) {
      adjustmentMatch.createdAt = range;
      conversionMatch.datetime_conversion = range;
    }
    // #3504 S2b: `given` reads the two record shapes, as before; any other
    // status reads the later payouts not (yet) paid in that state, and `all`
    // reads both. Today's filters read a payout's member, the admin who
    // scheduled it and its pay_at.
    const withRecords = status === 'given' || status === 'all';
    const payoutMatch: Record<string, unknown> = {
      status: status === 'all' ? { $in: [...UNPAID_PAYOUT_STATUSES] } : status,
    };
    if (memberId) payoutMatch.user_id = new Types.ObjectId(memberId);
    if (giverId) payoutMatch.admin_id = giverId;
    if (range) payoutMatch.pay_at = range;

    const scope = marketScopeFilter(query.countrySet);
    const trimmedLower = (path: string) => ({
      $toLower: { $trim: { input: { $ifNull: [path, ''] } } },
    });
    const pipeline: PipelineStage[] = [
      { $match: withRecords ? adjustmentMatch : NO_ROWS },
      {
        $project: {
          _id: 1,
          user_id: 1,
          amount: 1,
          currency: { $ifNull: ['$currency', 'USD'] },
          reason: 1,
          reference: { $ifNull: ['$reference', null] },
          given_by: '$admin_name',
          // #3504 S2b: set only on a record a later payout paid.
          scheduled_id: 1,
          pay_at: 1,
          late: 1,
          given_at: '$createdAt',
          source: { $literal: 'wallet_adjustment' },
          reward_kind: {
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
          },
        },
      },
      {
        $unionWith: {
          coll: CONVERSIONS_COLLECTION,
          pipeline: [
            { $match: withRecords ? conversionMatch : NO_ROWS },
            {
              $project: {
                _id: 1,
                user_id: 1,
                amount: '$payout',
                currency: { $ifNull: ['$currency', 'THB'] },
                reason: '$adv_sub1',
                reference: { $literal: null },
                given_by: { $literal: null },
                given_at: '$datetime_conversion',
                source: { $literal: 'reward_conversion' },
                reward_kind: {
                  $cond: [
                    { $gt: [{ $strLenCP: { $ifNull: ['$adv_sub3', ''] } }, 0] },
                    'prize',
                    null,
                  ],
                },
              },
            },
          ],
        },
      },
      ...(status === 'given'
        ? []
        : [
            {
              $unionWith: {
                coll: SCHEDULED_REWARDS_COLLECTION,
                pipeline: [
                  { $match: payoutMatch },
                  {
                    $project: {
                      _id: 1,
                      user_id: 1,
                      amount_minor: 1,
                      currency: 1,
                      reason: 1,
                      reference: { $ifNull: ['$reference', null] },
                      admin_name: 1,
                      given_at: { $literal: null },
                      source: { $literal: 'scheduled_reward' },
                      reward_kind: 1,
                      status: 1,
                      pay_at: 1,
                      not_given_code: 1,
                      cancelled_at: 1,
                      cancelled_by: 1,
                      cancel_reason: 1,
                    },
                  },
                ],
              },
            },
          ]),
      ...(kind ? [{ $match: { reward_kind: kind } }] : []),
      {
        $lookup: {
          from: USERS_COLLECTION,
          localField: 'user_id',
          foreignField: '_id',
          as: 'member',
        },
      },
      { $unwind: { path: '$member', preserveNullAndEmptyArrays: true } },
      // Same market rule as every scoped list (`mergeMarketScope`), applied to
      // the member: the home market also matches members with no market.
      ...(scope ? [{ $match: { 'member.market': scope.market } }] : []),
      // #4178: after the geo scope, so a search never finds a member outside
      // the admin's markets, not even by a whole member ID.
      ...(search ? [rewardSearchStage(search)] : []),
      ...historyOrder(status),
      {
        $facet: {
          rows: [{ $skip: (page - 1) * limit }, { $limit: limit }],
          total: [{ $count: 'n' }],
        },
      },
    ];

    const [facet] = (await this.walletAdjustmentModel
      .aggregate(pipeline, { maxTimeMS: REWARDS_READ_MAX_TIME_MS })
      .exec()) as Array<{
      rows?: Array<Record<string, unknown>>;
      total?: Array<{ n?: number }>;
    }>;
    return {
      rows: facet?.rows ?? [],
      total: Number(facet?.total?.[0]?.n ?? 0),
    };
  }

  async rewardGivers(countrySet: AdminCountrySet): Promise<RewardGiverRow[]> {
    const giverScope = marketScopeFilter(countrySet);
    const giverPipeline: PipelineStage[] = [
      { $match: { type: 'credit', partner_reversal: { $exists: false } } },
      { $project: { _id: 0, user_id: 1, giver_id: '$admin_id' } },
      {
        $unionWith: {
          coll: CONVERSIONS_COLLECTION,
          pipeline: [
            {
              $match: {
                offer_name: REWARD_CONVERSION_OFFER_NAME,
                conversion_status: { $ne: QUARANTINE_STATUS },
                reward_idempotency_actor_id: { $type: 'string' },
              },
            },
            {
              $project: {
                _id: 0,
                user_id: 1,
                giver_id: '$reward_idempotency_actor_id',
              },
            },
          ],
        },
      },
      ...(giverScope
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
            { $match: { 'member.market': giverScope.market } },
          ]
        : []),
      ...rewardGiverStages(),
    ];
    return (await this.walletAdjustmentModel
      .aggregate(giverPipeline, { maxTimeMS: REWARDS_READ_MAX_TIME_MS })
      .exec()) as RewardGiverRow[];
  }
}

/**
 * #3504 S2b, the contract's order: `status=scheduled` is the next payout
 * first (pay_at, then id, ascending); every other status is newest first by
 * the row's time (given_at, else pay_at), then id, descending. `given` keeps
 * today's sort exactly.
 */
function historyOrder(
  status: RewardHistoryPageQuery['status'],
): PipelineStage[] {
  if (status === 'given') return [{ $sort: { given_at: -1, _id: -1 } }];
  if (status === 'scheduled') return [{ $sort: { pay_at: 1, _id: 1 } }];
  return [
    { $addFields: { row_time: { $ifNull: ['$given_at', '$pay_at'] } } },
    { $sort: { row_time: -1, _id: -1 } },
  ];
}

/** The module lists this so Nest injects the adapter for the port. */
export const REWARDS_READ_PORT_PROVIDER: Provider = {
  provide: RewardsReadPort,
  useFactory: (
    pool: Pool | null | undefined,
    walletAdjustmentModel: Model<WalletAdjustment> | undefined,
    userModel: Model<User> | undefined,
  ): RewardsReadPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresRewardsReadAdapter(pool);
    }
    if (!walletAdjustmentModel || !userModel) {
      throw new Error(
        'WalletAdjustment and User Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoRewardsReadAdapter(walletAdjustmentModel, userModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
};
