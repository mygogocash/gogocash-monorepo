import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types, type PipelineStage } from 'mongoose';
import type { Pool } from 'pg';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { anomalousApprovedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Point } from 'src/point/schemas/point.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
  notASyntheticPayoutFilter,
} from 'src/withdraw/synthetic-payout-conversion';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { mergeMarketScope } from '../scope/admin-geo-scope';
import {
  MEMBER_ACTIVITY_EVENT_READS,
  MemberActivityPort,
  type MemberActivityEventQuery,
  type MemberActivityEventRow,
  type MemberActivityFeeRate,
  type MemberActivitySource,
  type MyCashbackAccountRow,
} from './member-activity.port';
import { PostgresMemberActivityAdapter } from './member-activity.postgres.adapter';
import type { MemberActivityCoreType } from './member-activity.types';

/**
 * Friends are listed for Thailand only, the same pin as the Referrals tab
 * (`REFERRAL_LIST_MARKET` in referrals.service.ts), so the timeline never
 * shows a friend the tab would not.
 */
const REFERRAL_LIST_MARKET = 'TH';

const PURCHASE: Record<string, unknown> = { ...notASyntheticPayoutFilter };

/**
 * What each event type adds to the member's rows, and the text fields the
 * search box matches with an escaped regex (the type's record and time field
 * are `MEMBER_ACTIVITY_EVENT_READS`).
 */
const EVENT_WHERE: Readonly<
  Record<
    MemberActivityCoreType,
    { where: Record<string, unknown>; searchFields: readonly string[] }
  >
> = {
  withdrawal_requested: { where: {}, searchFields: [] },
  withdrawal_approved: { where: {}, searchFields: [] },
  withdrawal_paid: { where: {}, searchFields: [] },
  withdrawal_rejected: { where: { status: 'rejected' }, searchFields: [] },
  withdrawal_returned: { where: {}, searchFields: [] },
  cashback_tracked: { where: PURCHASE, searchFields: ['offer_name'] },
  // Only when the row recorded when it changed; otherwise the tracked event
  // carries the current status.
  cashback_approved: {
    where: {
      ...PURCHASE,
      conversion_status: anomalousApprovedConversionStatusMongoMatch(),
    },
    searchFields: ['offer_name'],
  },
  // Quest prizes and admin "Create Reward" share this until #3114 gives admin
  // rewards their own record.
  reward: {
    where: {
      offer_name: { $ne: REFERRAL_BONUS_OFFER_NAME },
      $or: [
        { offer_name: QUEST_REWARD_OFFER_NAME },
        { quest_synthetic_reward: true },
      ],
    },
    searchFields: [],
  },
  // The wallet credit is the event. Its `referralpayouts` row is the audit
  // trail of the same money, so it is not listed a second time.
  invite_reward: {
    where: { offer_name: REFERRAL_BONUS_OFFER_NAME },
    searchFields: [],
  },
  wallet_credit: { where: { type: 'credit' }, searchFields: ['reason'] },
  wallet_debit: { where: { type: 'debit' }, searchFields: ['reason'] },
  points_earned: { where: { type: 'add' }, searchFields: [] },
  points_removed: { where: { type: 'remove' }, searchFields: [] },
  invite_joined: { where: {}, searchFields: [] },
};

/** Explicit field lists: nothing else (bank details, keys, contact) is read. */
const WITHDRAW_FIELDS =
  'status amount_total amount_net currency createdAt updatedAt approved_at paid_at returned_at';
// 18B (#4812, R119): of a line's `partner_reversal`, only the two fields that
// say it is the nightly clawback's take-back or give-back of a referral bonus.
const ADJUSTMENT_FIELDS =
  'type amount currency reason createdAt partner_reversal.kind partner_reversal.subject';
const POINT_FIELDS = 'type point action createdAt';
const FRIEND_FIELDS = 'createdAt';
const CONVERSION_PROJECTION = {
  _id: 1,
  offer_name: 1,
  quest_synthetic_reward: 1,
  conversion_status: 1,
  currency: 1,
  payout: 1,
  payoutNew: 1,
  datetime_conversion: 1,
  lifecycle_occurred_at: 1,
  // 18B (#4812, R119): the clawback's markers on a referral bonus, read only to
  // title a paid invite reward it took back.
  referral_bonus_reversal_open_at: 1,
  referral_bonus_reversal_final_at: 1,
} as const;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

type Stored = Record<string, unknown> & { _id: unknown };

/** A stored row with its own id as text; every other field as stored. */
function plain(row: Stored): MemberActivityEventRow {
  return { ...row, _id: String(row._id) };
}

/** The fee rate's two fields, each only when the stored row has it. */
function feeRateOf(row: Record<string, unknown>): MemberActivityFeeRate {
  const fee: MemberActivityFeeRate = {};
  if ('system' in row) fee.system = row.system;
  if ('max_cap' in row) fee.max_cap = row.max_cap;
  return fee;
}

/**
 * #6402 Part 7: the MongoDB side of `MemberActivityPort`, and the only file of
 * the timeline that injects a model. Every query is the one
 * `MemberActivityService` sent before the move: the same filters, pipeline,
 * projections, sorts, limits, lean reads and `.exec()`, with their keys in the
 * same order, and the same model calls in the same order (the recorded failure
 * steps count them). The offers join stays with the aggregation that runs it,
 * here, as the migration rules say.
 *
 * `eventRows` and `countEvents` each build the type's filter, so a type the
 * search cannot match sends neither read, as before.
 */
@Injectable()
export class MongoMemberActivityAdapter extends MemberActivityPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly userMyCashbackModel: Model<UserMyCashback>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
  }

  async findMyCashbackAccount(
    id: string,
  ): Promise<MyCashbackAccountRow | null> {
    const account = await this.userMyCashbackModel
      .findById(new Types.ObjectId(id))
      .select('_id')
      .lean()
      .exec();
    return account ? { _id: String(account._id) } : null;
  }

  async firstFeeRate(): Promise<MemberActivityFeeRate | null> {
    const fee = await this.feeRateModel.findOne().lean().exec();
    return fee ? feeRateOf(fee as unknown as Record<string, unknown>) : null;
  }

  async eventRows(
    query: MemberActivityEventQuery,
    limit: number,
    fee: MemberActivityFeeRate | null,
  ): Promise<MemberActivityEventRow[]> {
    const filter = this.filterOf(query);
    if (!filter) return [];
    const { source, timeField } = MEMBER_ACTIVITY_EVENT_READS[query.type];
    // Any event at merged rank < page*limit is within the newest page*limit
    // of its own type, so that many per type is enough to build the page.
    const sort = { [timeField]: -1 as const, _id: -1 as const };
    switch (source) {
      case 'conversion':
        return (
          (await this.conversionModel
            .aggregate(this.conversionPipeline(filter, sort, limit, fee))
            .exec()) as Stored[]
        ).map(plain);
      case 'withdraw':
        return this.findRows(
          this.withdrawModel,
          filter,
          sort,
          limit,
          WITHDRAW_FIELDS,
        );
      case 'adjustment':
        return this.findRows(
          this.walletAdjustmentModel,
          filter,
          sort,
          limit,
          ADJUSTMENT_FIELDS,
        );
      case 'point':
        return this.findRows(
          this.pointModel,
          filter,
          sort,
          limit,
          POINT_FIELDS,
        );
      case 'friend':
        return this.findRows(
          this.userModel,
          filter,
          sort,
          limit,
          FRIEND_FIELDS,
        );
    }
  }

  async countEvents(query: MemberActivityEventQuery): Promise<number> {
    const filter = this.filterOf(query);
    if (!filter) return 0;
    const model: Model<any> = {
      conversion: this.conversionModel,
      withdraw: this.withdrawModel,
      adjustment: this.walletAdjustmentModel,
      point: this.pointModel,
      friend: this.userModel,
    }[MEMBER_ACTIVITY_EVENT_READS[query.type].source];
    return model.countDocuments(filter).exec();
  }

  /** `null` when the search cannot match this type at all. */
  private filterOf(
    query: MemberActivityEventQuery,
  ): Record<string, unknown> | null {
    const { source, timeField } = MEMBER_ACTIVITY_EVENT_READS[query.type];
    const { where, searchFields } = EVENT_WHERE[query.type];
    const clauses: Record<string, unknown>[] = [
      memberClause(source, new Types.ObjectId(query.memberId)),
    ];
    if (Object.keys(where).length) clauses.push(where);
    clauses.push({
      [timeField]: {
        $type: 'date',
        ...(query.start ? { $gte: query.start } : {}),
        ...(query.endExclusive ? { $lt: query.endExclusive } : {}),
      },
    });

    if (query.search) {
      const anyOf: Record<string, unknown>[] = [];
      if (OBJECT_ID_HEX.test(query.search)) {
        anyOf.push({ _id: new Types.ObjectId(query.search) });
      }
      const pattern = escapeRegexLiteral(query.search);
      for (const field of searchFields) {
        anyOf.push({ [field]: { $regex: pattern, $options: 'i' } });
      }
      if (!anyOf.length) return null;
      clauses.push({ $or: anyOf });
    }

    const filter: Record<string, unknown> = { $and: clauses };
    return source === 'friend'
      ? mergeMarketScope(
          { ...filter, market: REFERRAL_LIST_MARKET },
          query.countrySet,
        )
      : filter;
  }

  private async findRows(
    model: Model<any>,
    filter: Record<string, unknown>,
    sort: Record<string, -1>,
    limit: number,
    fields: string,
  ): Promise<MemberActivityEventRow[]> {
    return (
      (await model
        .find(filter)
        .select(fields)
        .sort(sort)
        .limit(limit)
        .lean()
        .exec()) as Stored[]
    ).map(plain);
  }

  /**
   * The member's amount is `payoutNew` from the shared payout stages (#2848),
   * the number the wallet pays: after the fee and Max cap for a purchase, in
   * full for a payout. Without a FeeRate row a purchase's amount is unknown,
   * so the stages are left out and the service shows `null`.
   */
  private conversionPipeline(
    filter: Record<string, unknown>,
    sort: Record<string, -1>,
    limit: number,
    fee: MemberActivityFeeRate | null,
  ): PipelineStage[] {
    const pipeline: PipelineStage[] = [
      { $match: filter },
      { $sort: sort },
      { $limit: limit },
    ];
    if (fee) {
      pipeline.push(
        {
          // Source-pinned offer join, the same as listCheckWithdrawNew.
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
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        ...buildConversionPayoutStages({
          feeSystemPercent: Number(fee.system ?? 0),
          feeMaxCap: Number(fee.max_cap ?? 0),
          maxCapEnforceFrom: resolveMaxCapEnforceFrom(
            process.env.MAX_CAP_ENFORCE_FROM,
          ),
        }),
      );
    }
    pipeline.push({ $project: CONVERSION_PROJECTION });
    return pipeline;
  }
}

function memberClause(
  source: MemberActivitySource,
  member: Types.ObjectId,
): Record<string, unknown> {
  switch (source) {
    case 'conversion':
      return buildUserConversionScopeFilter(member);
    case 'friend':
      return { referred_by: member.toHexString() };
    default:
      return { user_id: member };
  }
}

/** The timeline port, switched via `DATA_STORE` for the admin module's providers. */
export const MEMBER_ACTIVITY_PORT_PROVIDER: Provider = {
  provide: MemberActivityPort,
  useFactory: (
    pool: Pool | undefined,
    userModel?: Model<User>,
    userMyCashbackModel?: Model<UserMyCashback>,
    withdrawModel?: Model<Withdraw>,
    conversionModel?: Model<Conversion>,
    walletAdjustmentModel?: Model<WalletAdjustment>,
    pointModel?: Model<Point>,
    feeRateModel?: Model<FeeRate>,
  ) => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMemberActivityAdapter(pool);
    }
    return new MongoMemberActivityAdapter(
      userModel!,
      userMyCashbackModel!,
      withdrawModel!,
      conversionModel!,
      walletAdjustmentModel!,
      pointModel!,
      feeRateModel!,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(Point.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};
