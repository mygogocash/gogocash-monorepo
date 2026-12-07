import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { sanitizeAllowlistedMongoFilter } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { Offer } from 'src/offer/schemas/offer.schema';
import { resolveReferralBonusPercent } from 'src/point/referral-bonus-hook';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import {
  QuestOutbox,
  type QuestOutboxDocument,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  settleReferralClaim,
  type ReferralClaimSettleDeps,
  type ReferralClaimSettleInput,
  type ReferralClaimSettlement,
} from 'src/user/referral-claim-settle';
import { referralVisitConvertedIndexReady } from 'src/user/referral-visit-converted-index.migration';
import { ReferralClaim } from 'src/user/schemas/referral-claim.schema';
import { ReferralFunnelDay } from 'src/user/schemas/referral-funnel-day.schema';
import { ReferralLinkOpen } from 'src/user/schemas/referral-link-open.schema';
import { ReferralVisit } from 'src/user/schemas/referral-visit.schema';
import { User } from 'src/user/schemas/user.schema';
import { CONVERSION_CAP_IDENTITY_FIELDS } from 'src/withdraw/conversion-offer-identity.util';
import { loadOfferMaxCapIndex } from 'src/withdraw/conversion-offer-identity.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { PURCHASE_TERMS_NET_FIELDS } from 'src/withdraw/withdraw-conversion-cap';

import {
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  type AdminReferralsInsightPeopleRow,
  type AdminReferralsPayoutRow,
  AdminReferralsPort,
  type AdminReferralsUserRow,
} from './admin-referrals.port';
import { PostgresAdminReferralsAdapter } from './admin-referrals.postgres.adapter';
import type {
  ReferralFunnelDeadLinkRow,
  ReferralFunnelTallyRow,
} from './referral-funnel';

/**
 * MongoDB adapter for {@link AdminReferralsPort}.
 */
@Injectable()
export class MongoAdminReferralsAdapter extends AdminReferralsPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(ReferralPayout.name)
    private readonly referralPayoutModel: Model<ReferralPayout>,
    @Optional()
    @InjectModel(ReferralFunnelDay.name)
    private readonly referralFunnelDayModel?: Model<ReferralFunnelDay>,
    @Optional()
    @InjectModel(ReferralVisit.name)
    private readonly referralVisitModel?: Model<ReferralVisit>,
    @Optional()
    @InjectModel(ReferralLinkOpen.name)
    private readonly referralLinkOpenModel?: Model<ReferralLinkOpen>,
    @Optional()
    @InjectModel(ReferralClaim.name)
    private readonly referralClaimModel?: Model<ReferralClaim>,
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<Conversion>,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    @Optional()
    @InjectModel(QuestOutbox.name)
    private readonly questOutboxModel?: Model<QuestOutboxDocument>,
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
  ) {
    super();
  }

  hasUnpaidDeps(): boolean {
    return Boolean(
      this.conversionModel && this.feeRateModel && this.offerModel,
    );
  }

  async readUnpaidBonusInputs() {
    const [fee, livePercent, docs] = await Promise.all([
      this.feeRateModel!.findOne().lean().exec(),
      resolveReferralBonusPercent(this.feeRateModel!),
      this.conversionModel!.find({
        referral_bonus_dispatch_status: { $exists: true },
      })
        .select(
          'conversion_id user_id payout datetime_conversion ' +
            'referral_bonus_dispatch_status referral_bonus_dispatch_outcome ' +
            'referral_bonus_dispatch_next_attempt_at ' +
            'referral_bonus_dispatch_percent createdAt updatedAt ' +
            'conversion_status ' +
            CONVERSION_CAP_IDENTITY_FIELDS.join(' ') +
            ' ' +
            PURCHASE_TERMS_NET_FIELDS.join(' '),
        )
        .lean()
        .exec(),
    ]);
    const markedDocs = (docs ?? []) as unknown as Record<string, unknown>[];
    const offerMaxCaps = await loadOfferMaxCapIndex(
      this.offerModel as never,
      markedDocs,
    );
    return {
      fee: fee as unknown as Record<string, unknown> | null,
      livePercent,
      markedDocs,
      offerMaxCaps,
    };
  }

  async findUsersWithInviterByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    if (!ids.length) return [];
    return (await this.userModel
      .find({ _id: { $in: [...ids] } })
      .select('username referred_by')
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
  }

  async findUserUsernamesByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    if (!ids.length) return [];
    return (await this.userModel
      .find({ _id: { $in: [...ids] } })
      .select('username')
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
  }

  hasFunnelDeps(): boolean {
    return Boolean(
      this.referralFunnelDayModel &&
      this.referralVisitModel &&
      this.referralLinkOpenModel,
    );
  }

  async readFunnelAggregates(input: {
    dayFilter: Record<string, unknown>;
    openedWindow: Record<string, unknown>;
    minOpens: number;
    deadLimit: number;
    deadPercentExpression: Record<string, unknown>;
  }) {
    const [tally, deadLinks, holdingRows] = await Promise.all([
      this.referralFunnelDayModel!.aggregate<ReferralFunnelTallyRow>([
        { $match: input.dayFilter },
        {
          $group: {
            _id: { device: '$device', step: '$step' },
            count: { $sum: '$count' },
          },
        },
        {
          $project: {
            _id: 0,
            count: 1,
            device: '$_id.device',
            step: '$_id.step',
          },
        },
      ]),
      this.referralLinkOpenModel!.aggregate<ReferralFunnelDeadLinkRow>([
        { $match: input.openedWindow },
        {
          $group: {
            _id: '$referral_code',
            opened: { $sum: 1 },
            shown: { $sum: { $cond: ['$resolved', 1, 0] } },
          },
        },
        { $match: { opened: { $gte: input.minOpens } } },
        { $match: { $expr: { $lt: ['$shown', '$opened'] } } },
        { $addFields: { deadPercent: input.deadPercentExpression } },
        { $sort: { deadPercent: -1, opened: -1, _id: 1 } },
        { $limit: input.deadLimit },
        { $project: { _id: 0, opened: 1, referralCode: '$_id', shown: 1 } },
      ]),
      this.referralVisitModel!.aggregate<{
        visitors?: number;
        nextDeletion?: Date | null;
      }>([
        { $match: { expires_at: { $exists: true, $ne: null } } },
        {
          $group: {
            _id: null,
            nextDeletion: { $min: '$expires_at' },
            visitors: { $sum: 1 },
          },
        },
      ]),
    ]);
    return { tally, deadLinks, holdingRows };
  }

  async findFriendsPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ users: AdminReferralsUserRow[]; total: number }> {
    const [users, total] = await Promise.all([
      this.userModel
        .find(input.filter)
        .select('email username referred_by referral_code createdAt')
        .sort({ createdAt: -1 })
        .skip(input.skip)
        .limit(input.limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(input.filter).exec(),
    ]);
    return {
      users: users as unknown as AdminReferralsUserRow[],
      total,
    };
  }

  async findReferrersInScope(
    referrerIds: readonly string[],
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<AdminReferralsUserRow[]> {
    if (!referrerIds.length) return [];
    return (await this.userModel
      .find(mergeMarketScope({ _id: { $in: [...referrerIds] } }, countrySet))
      .select('email username')
      .lean()
      .exec()) as unknown as AdminReferralsUserRow[];
  }

  async findCandidateFriendIdsInScope(
    filter: Record<string, unknown>,
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Array<{ _id?: unknown }>> {
    return (await this.userModel
      .find(mergeMarketScope(filter, countrySet))
      .select('_id')
      .lean()
      .exec()) as unknown as Array<{ _id?: unknown }>;
  }

  async findPayoutsByReferees(
    refereeIds: readonly Types.ObjectId[],
    fields: string,
  ): Promise<Record<string, unknown>[]> {
    if (!refereeIds.length) return [];
    return (await this.referralPayoutModel
      .find({ referee_id: { $in: [...refereeIds] } }, fields)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
  }

  async findUserById(
    userId: Types.ObjectId,
    select?: string,
  ): Promise<Record<string, unknown> | null> {
    const query = this.userModel.findById(userId);
    if (select) query.select(select);
    return (await query.lean().exec()) as unknown as Record<
      string,
      unknown
    > | null;
  }

  async findUserUsernameByIdCatching(
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    return (await this.userModel
      .findById(userId)
      .select('username')
      .lean()
      .exec()
      .catch(() => null)) as unknown as Record<string, unknown> | null;
  }

  async findUserUsernameInScopeCatching(
    userId: string,
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Record<string, unknown> | null> {
    return (await this.userModel
      .findOne(mergeMarketScope({ _id: userId }, countrySet))
      .select('username')
      .lean()
      .exec()
      .catch(() => null)) as unknown as Record<string, unknown> | null;
  }

  hasClaimsDep(): boolean {
    return Boolean(this.referralClaimModel);
  }

  async findReferralClaimsPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ rows: Record<string, unknown>[]; total: number }> {
    const safeFilter = sanitizeAllowlistedMongoFilter(
      input.filter,
      new Set(['status']),
      'referral claim filter',
    );
    const [rows, total] = await Promise.all([
      this.referralClaimModel!.find(safeFilter)
        .sort({ createdAt: 1 })
        .skip(input.skip)
        .limit(input.limit)
        .lean()
        .exec(),
      this.referralClaimModel!.countDocuments(safeFilter).exec(),
    ]);
    return {
      rows: rows as unknown as Record<string, unknown>[],
      total,
    };
  }

  async findClaimPartiesByIds(
    ids: readonly unknown[],
  ): Promise<Record<string, unknown>[]> {
    return (await this.userModel
      .find({ _id: { $in: [...ids] } })
      .select('username referral_code')
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
  }

  settleClaim(
    input: ReferralClaimSettleInput,
    warn: (message: string) => void,
  ): Promise<ReferralClaimSettlement> {
    return settleReferralClaim(
      {
        claimModel: this
          .referralClaimModel as unknown as ReferralClaimSettleDeps['claimModel'],
        userModel: this
          .userModel as unknown as ReferralClaimSettleDeps['userModel'],
        questOutboxModel: this.questOutboxModel as unknown as
          ReferralClaimSettleDeps['questOutboxModel'] | undefined,
        warn,
      },
      input,
    );
  }

  hasVisitDep(): boolean {
    return Boolean(this.referralVisitModel);
  }

  async findConvertedVisitsForFriend(
    friendId: Types.ObjectId,
    select?: string,
  ): Promise<Record<string, unknown>[]> {
    const query = this.referralVisitModel!.find({
      converted_user_id: friendId,
    });
    if (select) query.select(select);
    return (await query.lean().exec()) as unknown as Record<string, unknown>[];
  }

  isInviteCodeJourneysIndexReady(): Promise<boolean> {
    return referralVisitConvertedIndexReady(
      this.referralVisitModel!.collection,
    );
  }

  async findInviteCodeJourneyVisits(input: {
    filter: Record<string, unknown>;
    select: string;
    sort: Record<string, 1 | -1>;
    hint: string;
    limit: number;
  }): Promise<Record<string, unknown>[]> {
    return (await this.referralVisitModel!.find(input.filter)
      .select(input.select)
      .sort(input.sort)
      .hint(input.hint)
      .limit(input.limit)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
  }

  async findInviterCodeById(
    id: string,
  ): Promise<{ referral_code?: string } | null> {
    return (await this.userModel
      .findById(id)
      .select('referral_code')
      .lean()
      .exec()) as unknown as { referral_code?: string } | null;
  }

  async findInviterIdByCode(code: string): Promise<{ _id?: unknown } | null> {
    return (await this.userModel
      .findOne({ referral_code: code })
      .select('_id')
      .lean()
      .exec()) as unknown as { _id?: unknown } | null;
  }

  async findFriendsByIdsWithMarketScope(
    ids: readonly unknown[],
    marketScope: Record<string, unknown>,
  ): Promise<Array<{ _id?: unknown; createdAt?: unknown }>> {
    return (await this.userModel
      .find({
        _id: { $in: [...ids] },
        ...marketScope,
      })
      .select('_id createdAt')
      .lean()
      .exec()) as unknown as Array<{ _id?: unknown; createdAt?: unknown }>;
  }

  async findFriendsForSummary(input: {
    inviterIdHex: string;
    market: string;
    countrySet: AdminGeoAccess['countrySet'];
  }): Promise<Array<{ _id?: unknown }>> {
    return (await this.userModel
      .find(
        mergeMarketScope(
          {
            referred_by: input.inviterIdHex,
            market: input.market,
          },
          input.countrySet,
        ),
      )
      .select('_id')
      .lean()
      .exec()) as unknown as Array<{ _id?: unknown }>;
  }

  async readInsightsData(input: {
    listMarket: string;
    withinWindow: Record<string, unknown>;
    paidWindow: Record<string, unknown>;
    purchaseStatuses: readonly string[];
  }): Promise<{
    people: AdminReferralsInsightPeopleRow[];
    payouts: Record<string, unknown>[];
  }> {
    const [people, payouts] = await Promise.all([
      this.userModel.aggregate<AdminReferralsInsightPeopleRow>([
        {
          $match: {
            referred_by: { $exists: true, $nin: [null, ''] },
            market: input.listMarket,
            ...input.withinWindow,
          },
        },
        {
          $lookup: {
            from: 'conversions',
            let: { friend: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$user_id', '$$friend'] },
                  conversion_status: { $in: [...input.purchaseStatuses] },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'purchases',
          },
        },
        {
          $group: {
            _id: null,
            friends_joined: { $sum: 1 },
            friends_shopped: {
              $sum: { $cond: [{ $gt: [{ $size: '$purchases' }, 0] }, 1, 0] },
            },
            inviters: { $addToSet: '$referred_by' },
          },
        },
        {
          $project: {
            _id: 0,
            friends_joined: 1,
            friends_shopped: 1,
            inviters: { $size: '$inviters' },
          },
        },
      ]),
      this.referralPayoutModel
        .find(
          input.paidWindow,
          'idempotency_key bonus_amount voided_at createdAt paid_at',
        )
        .lean()
        .exec(),
    ]);
    return {
      people,
      payouts: payouts as unknown as Record<string, unknown>[],
    };
  }

  async findPayoutLedgerPage(input: {
    filter: Record<string, unknown>;
    select: string;
    skip: number;
    limit: number;
  }): Promise<{ rows: AdminReferralsPayoutRow[]; total: number }> {
    const [page, total] = await Promise.all([
      this.referralPayoutModel
        .find(input.filter)
        .select(input.select)
        .sort({ createdAt: -1 })
        .skip(input.skip)
        .limit(input.limit)
        .lean()
        .exec(),
      this.referralPayoutModel.countDocuments(input.filter).exec(),
    ]);
    return {
      rows: page as unknown as AdminReferralsPayoutRow[],
      total,
    };
  }

  async findPayoutLedgerAll(input: {
    filter: Record<string, unknown>;
    select: string;
    maxTimeMS: number;
    sortDesc?: boolean;
  }): Promise<AdminReferralsPayoutRow[]> {
    const query = input.sortDesc
      ? this.referralPayoutModel
          .find(input.filter)
          .select(input.select)
          .sort({ createdAt: -1 })
      : this.referralPayoutModel.find(input.filter, input.select);
    return (await query
      .lean()
      .maxTimeMS(input.maxTimeMS)
      .exec()) as unknown as AdminReferralsPayoutRow[];
  }

  async findConversionBonusRowsByKeys(
    keys: readonly string[],
    maxTimeMS?: number,
  ): Promise<Record<string, unknown>[]> {
    if (!this.conversionModel) {
      throw new Error(
        'The referral bonus rows cannot be read: the Conversion model is not injected.',
      );
    }
    const read = this.conversionModel
      .find(
        { referral_bonus_payout_key: { $in: [...keys], $type: 'string' } },
        'referral_bonus_payout_key conversion_status referral_bonus_settled_at currency referral_bonus_reversal_open_at referral_bonus_reversal_final_at',
      )
      .lean();
    if (maxTimeMS !== undefined) read.maxTimeMS(maxTimeMS);
    return (await read.exec()) as unknown as Record<string, unknown>[];
  }
}

export function mongoAdminReferralsAdapterFromLegacyArgs(
  args: readonly unknown[],
): {
  adapter: MongoAdminReferralsAdapter;
  referralProgramme: unknown;
} {
  return {
    adapter: new MongoAdminReferralsAdapter(
      args[0] as Model<User>,
      args[1] as Model<ReferralPayout>,
      args[3] as Model<ReferralFunnelDay> | undefined,
      args[4] as Model<ReferralVisit> | undefined,
      args[5] as Model<ReferralLinkOpen> | undefined,
      args[6] as Model<ReferralClaim> | undefined,
      args[7] as Model<Conversion> | undefined,
      args[8] as Model<FeeRate> | undefined,
      args[9] as Model<QuestOutboxDocument> | undefined,
      args[10] as Model<Offer> | undefined,
    ),
    referralProgramme: args[2],
  };
}

export const ADMIN_REFERRALS_PORT_PROVIDER: Provider = {
  provide: AdminReferralsPort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    referralPayoutModel: Model<ReferralPayout> | undefined,
    referralFunnelDayModel: Model<ReferralFunnelDay> | undefined,
    referralVisitModel: Model<ReferralVisit> | undefined,
    referralLinkOpenModel: Model<ReferralLinkOpen> | undefined,
    referralClaimModel: Model<ReferralClaim> | undefined,
    conversionModel: Model<Conversion> | undefined,
    feeRateModel: Model<FeeRate> | undefined,
    questOutboxModel: Model<QuestOutboxDocument> | undefined,
    offerModel: Model<Offer> | undefined,
  ): AdminReferralsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminReferralsAdapter(pool);
    }
    if (!userModel || !referralPayoutModel) {
      throw new Error(
        'User and ReferralPayout Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminReferralsAdapter(
      userModel,
      referralPayoutModel,
      referralFunnelDayModel,
      referralVisitModel,
      referralLinkOpenModel,
      referralClaimModel,
      conversionModel,
      feeRateModel,
      questOutboxModel,
      offerModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(ReferralPayout.name), optional: true },
    { token: getModelToken(ReferralFunnelDay.name), optional: true },
    { token: getModelToken(ReferralVisit.name), optional: true },
    { token: getModelToken(ReferralLinkOpen.name), optional: true },
    { token: getModelToken(ReferralClaim.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(QuestOutbox.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
