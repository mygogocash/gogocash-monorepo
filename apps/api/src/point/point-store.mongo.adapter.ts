import {
  BadRequestException,
  ConflictException,
  FactoryProvider,
  HttpException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import {
  AdminCountrySet,
  mergeMarketScope,
} from 'src/admin/scope/admin-geo-scope';
import {
  isAccountClosed,
  MEMBER_CREDIT_STATE_PROJECTION,
} from 'src/admin/wallets/frozen-wallet-refusal';
import { Brand } from 'src/brand/schemas/brand.schema';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoTokenFor,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { CASHBACK_ALLOWED_CLAUSE } from 'src/offer/cashback-allowed';
import {
  LinkedBrandNames,
  loadLinkedBrandNames,
} from 'src/offer/customer-offer-names';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  NOT_MERGED,
  hasMergePointer,
  refuseIfMerged,
} from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import { buildApprovedUserConversionsFilter } from 'src/withdraw/conversion-user-id.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { isPointLedgerDuplicateKeyError } from './admin-point-grant';
import { pointLedgerKeyFilter } from './point-ledger-idempotency';
import {
  acceptExistingAdminPointGrant,
  assertLockedAdminPointRecipientOpen,
  CommitAdminPointGrantInput,
  CommitAdminPointGrantResult,
  DeeplinkSummaryRow,
  InsertPointNoKeyInput,
  LegacyQuestExtraOffer,
  MemberLockedCreditRefusals,
  MemberLockedPointCreditResult,
  MemberMergeState,
  LegacyQuestRankParts,
  MirrorActiveQuestExtraPointsInput,
  PointStorePort,
  QuestRankUserConversionsResult,
  UpdateQuestCampaignStoreInput,
  UpdateQuestRewardsStoreInput,
  UpdateQuestTasksStoreInput,
  UpsertIdempotentPointInput,
  UpsertIdempotentPointResult,
} from './point-store.port';
import { PostgresPointStoreAdapter } from './point-store.postgres.adapter';
import { PURCHASE_BALANCE_ONLY_ACTION } from './purchase-balance-only';
import { activeQuestFilter } from './quest-active-filter';
import { questCoveringRangeFilter } from './quest-range-containment';
import { buildTaskV2QuestRankPipeline } from './quest-task-v2-leaderboard';
import { questWindowOverlapScope } from './quest-type';
import { overlappingQuestFilter } from './quest-window-overlap';
import { Point } from './schemas/point.schema';
import { Quest } from './schemas/quest.schema';
import { SocialReward } from './schemas/social-reward.schema';

const ACTIVE_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
  ...CASHBACK_ALLOWED_CLAUSE,
};

/**
 * Thrown inside `creditPointsUnderMemberLock`'s transaction to abort it when
 * the locked member holds a merge pointer or is closed (and the caller keeps
 * no record), or when the caller's record already holds a refusal, and
 * answered as that outcome once it has aborted, so the refusal leaves no
 * lock bump.
 */
class MemberCreditRefused extends Error {
  constructor(readonly outcome: 'merged' | 'closed' | 'refused') {
    super(`member_credit_refused_${outcome}`);
  }
}

const QUEST_TASK_OFFER_SELECT =
  'offer_id merchant_id offer_name offer_name_display logo logo_circle logo_mobile logo_desktop tracking_link preview_url disabled status extra_point countries_iso countries';
const PUBLIC_QUEST_TASK_OFFER_SELECT = `${QUEST_TASK_OFFER_SELECT} brand_id`;

/**
 * Mongoose-backed {@link PointStorePort} adapter preserving exact call shapes,
 * projections, populations, and error semantics of the legacy model wiring.
 */
export class MongoPointStoreAdapter extends PointStorePort {
  constructor(
    private readonly userModel: Model<User>,
    private readonly pointModel: Model<Point>,
    private readonly conversionModel: Model<Conversion>,
    private readonly offerModel: Model<Offer>,
    private readonly questModel: Model<Quest>,
    private readonly socialRewardModel: Model<SocialReward>,
    private readonly deeplinkModel: Model<Deeplink>,
    private readonly membershipTierModel: Model<MembershipTier>,
    private readonly brandModel?: Model<Brand>,
  ) {
    super();
  }

  async upsertIdempotentPoint(
    input: UpsertIdempotentPointInput,
  ): Promise<UpsertIdempotentPointResult> {
    const pointEntry = {
      user_id: new Types.ObjectId(input.userId),
      point: input.point,
      conversion_id: input.conversion_id,
      type: input.type,
      action: input.action,
      idempotency_key: input.idempotency_key,
    };
    try {
      const rawResult = (await this.pointModel
        .findOneAndUpdate(
          { idempotency_key: input.idempotency_key },
          { $setOnInsert: pointEntry },
          {
            upsert: true,
            returnDocument: 'after',
            setDefaultsOnInsert: true,
            includeResultMetadata: true,
          },
        )
        .exec()) as {
        value: Point | null;
        upsertedId?: unknown;
        lastErrorObject?: { upserted?: unknown };
      };
      const upsertedId =
        rawResult.upsertedId ?? rawResult.lastErrorObject?.upserted;
      return {
        value: rawResult.value as unknown as Record<string, unknown> | null,
        inserted: upsertedId != null,
      };
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const winner = await this.pointModel
        .findOne({ idempotency_key: input.idempotency_key })
        .exec();
      if (winner) {
        return {
          value: winner as unknown as Record<string, unknown>,
          inserted: false,
        };
      }
      throw error;
    }
  }

  async creditPointsUnderMemberLock(
    input: UpsertIdempotentPointInput,
    refusals: MemberLockedCreditRefusals,
  ): Promise<MemberLockedPointCreditResult> {
    const memberId = new Types.ObjectId(input.userId);
    const pointEntry = {
      user_id: memberId,
      point: input.point,
      conversion_id: input.conversion_id,
      type: input.type,
      action: input.action,
      idempotency_key: input.idempotency_key,
    };
    const keyFilter = pointLedgerKeyFilter(input.idempotency_key);
    const session = await this.pointModel.db.startSession();
    let result: MemberLockedPointCreditResult | undefined;
    try {
      await session.withTransaction(async () => {
        result = undefined;
        const spent = await this.pointModel
          .findOne(keyFilter)
          .session(session)
          .lean()
          .exec();
        if (spent) {
          result = {
            outcome: 'replayed',
            value: spent as unknown as Record<string, unknown>,
          };
          return;
        }
        const member = await this.userModel
          .findOneAndUpdate(
            { _id: memberId, ...NOT_MERGED },
            { $inc: { withdraw_lock_seq: 1 } },
            {
              returnDocument: 'after',
              session,
              projection: {
                ...MEMBER_CREDIT_STATE_PROJECTION,
                merged_into_user_id: 1,
              },
            },
          )
          .lean()
          .exec();
        if (!member) {
          // Read lean in the lock's own transaction: a malformed pointer
          // still reads as merged (fails closed).
          const row = await this.userModel
            .findOne({ _id: memberId })
            .select({ merged_into_user_id: 1 })
            .session(session)
            .lean()
            .exec();
          result = {
            outcome: row && hasMergePointer(row) ? 'merged' : 'missing',
          };
          return;
        }
        // NOT_MERGED's null also matches a malformed pointer such as [null],
        // so any stored pointer is refused on the locked row too (#9046
        // review). Then a refusal the caller's record already holds, then
        // closed, when refused: the house order. The throw aborts the
        // transaction, so the refusal leaves no lock bump.
        if (hasMergePointer(member)) throw new MemberCreditRefused('merged');
        const record = refusals.record;
        // A token for this attempt only: withTransaction starts a new
        // transaction on each retry, and a token outlives none.
        const tx = record ? mongoTokenFor(session) : null;
        // The lock's $inc above conflicts with any credit of this member
        // that committed after this snapshot began, and a conflict retries
        // the whole attempt, so a refusal another credit stored under the
        // lock is in this snapshot or this attempt does not commit (#9095
        // follow-up).
        if (record && (await record.refusedBefore(tx))) {
          throw new MemberCreditRefused('refused');
        }
        if (refusals.closed && isAccountClosed(member)) {
          if (!record) throw new MemberCreditRefused('closed');
          // Stored in this transaction, it commits with the lock bump, so no
          // later credit of the record can pass it.
          await record.storeClosedRefusal(tx);
          result = { outcome: 'closed' };
          return;
        }
        const [created] = await this.pointModel.create([pointEntry], {
          session,
        });
        // The paid mark commits with the row, or neither does.
        await record?.markPaid(tx);
        result = {
          outcome: 'inserted',
          value: (
            created as unknown as { toObject(): Record<string, unknown> }
          ).toObject(),
        };
      });
    } catch (error) {
      if (error instanceof MemberCreditRefused) {
        return { outcome: error.outcome };
      }
      if (!isPointLedgerDuplicateKeyError(error)) throw error;
      const winner = await this.pointModel.findOne(keyFilter).lean().exec();
      if (!winner) throw error;
      return {
        outcome: 'replayed',
        value: winner as unknown as Record<string, unknown>,
      };
    } finally {
      await session.endSession();
    }
    if (!result) {
      throw new Error('point_credit_under_member_lock_without_outcome');
    }
    return result;
  }

  async insertPointIfNoLegacyDuplicate(
    input: InsertPointNoKeyInput,
  ): Promise<{ row: Record<string, unknown>; inserted: boolean }> {
    const pointDup = await this.pointModel
      .findOne({
        user_id: new Types.ObjectId(input.userId),
        conversion_id: input.conversion_id,
        type: 'add',
        action: input.action,
      })
      .exec();

    if (!pointDup) {
      const pointEntry = new this.pointModel({
        user_id: new Types.ObjectId(input.userId),
        point: input.point,
        conversion_id: input.conversion_id,
        type: 'add',
        action: input.action,
      });
      const savedPoint = await pointEntry.save();
      return {
        row: savedPoint as unknown as Record<string, unknown>,
        inserted: true,
      };
    }

    return {
      row: pointDup as unknown as Record<string, unknown>,
      inserted: false,
    };
  }

  async findUserIdById(id: string): Promise<string | null> {
    const byId = await this.userModel.findById(id).select('_id').lean().exec();
    return byId ? String((byId as { _id: unknown })._id) : null;
  }

  async memberMergeState(userId: string): Promise<MemberMergeState> {
    // Lean, so a malformed pointer Mongoose cannot cast still reads as merged.
    const row = await this.userModel
      .findOne({ _id: new Types.ObjectId(userId) })
      .select({ merged_into_user_id: 1 })
      .lean()
      .exec();
    if (!row) return 'missing';
    return hasMergePointer(row) ? 'merged' : 'open';
  }

  async findUsersByFieldIn(
    field: 'email' | 'mobile',
    candidates: readonly string[],
    limit: number,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = (await this.userModel
      .find({ [field]: { $in: candidates } })
      .select(`_id ${field}`)
      .limit(limit)
      .lean()
      .exec()) as unknown as Record<string, unknown>[] | null;
    return rows ?? [];
  }

  async commitAdminPointGrant(
    input: CommitAdminPointGrantInput,
  ): Promise<CommitAdminPointGrantResult> {
    const ledgerEffect = {
      ...input.ledgerEffect,
      user_id: new Types.ObjectId(input.recipientId),
    };
    const session = await this.pointModel.db.startSession();
    let granted: Record<string, unknown> | undefined;
    let replayed = false;
    try {
      try {
        await session.withTransaction(async () => {
          const existing = await this.pointModel
            .findOne({ idempotency_key: input.ledgerEffect.idempotency_key })
            .session(session)
            .exec();
          if (existing) {
            granted = acceptExistingAdminPointGrant(
              existing,
              ledgerEffect,
              input.requestKey,
            );
            replayed = true;
            return;
          }

          const memberId = new Types.ObjectId(input.recipientId);
          const member = await this.userModel
            .findOneAndUpdate(
              { _id: memberId, ...NOT_MERGED },
              { $inc: { withdraw_lock_seq: 1 } },
              {
                returnDocument: 'after',
                session,
                projection: { ...MEMBER_CREDIT_STATE_PROJECTION, email: 1 },
              },
            )
            .lean()
            .exec();
          if (!member) {
            await refuseIfMerged(this.userModel, memberId, session);
            throw new BadRequestException('That member does not exist.');
          }
          assertLockedAdminPointRecipientOpen(
            member as Record<string, unknown>,
            input.actor,
          );

          const [created] = await this.pointModel.create([ledgerEffect], {
            session,
          });
          granted = created as unknown as Record<string, unknown>;
          await input.appendMongoActivity(
            input.activityInput(String(granted._id)),
            session,
          );
        });
      } catch (error) {
        if (!isPointLedgerDuplicateKeyError(error)) throw error;
        const winner = await this.pointModel
          .findOne({ idempotency_key: input.ledgerEffect.idempotency_key })
          .exec();
        if (!winner) throw error;
        granted = acceptExistingAdminPointGrant(
          winner,
          ledgerEffect,
          input.requestKey,
        );
        replayed = true;
      }
    } finally {
      await session.endSession();
    }

    if (!granted) {
      throw new ConflictException('The points grant was not committed.');
    }

    return { granted, replayed };
  }

  async userExists(userId: string): Promise<boolean> {
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(userId),
    });
    return Boolean(user);
  }

  async findQuestRankConversionUsers(input: {
    startDate?: string;
    endDate?: string;
    userId?: string;
    countrySet: AdminCountrySet;
  }): Promise<Array<{ user_id: string }>> {
    let filter: Record<string, unknown> = input.userId
      ? buildApprovedUserConversionsFilter(input.userId)
      : {
          conversion_status: approvedConversionStatusMongoMatch(),
          user_id: { $exists: true, $ne: null },
        };
    filter = mergeMarketScope(filter, input.countrySet);

    if (input.startDate && input.endDate) {
      filter.datetime_conversion = {
        $gte: new Date(input.startDate),
        $lte: new Date(input.endDate),
      };
    }

    const grouped = await this.conversionModel.aggregate([
      { $match: filter },
      { $group: { _id: '$aff_sub1' } },
      { $project: { user_id: { $substr: ['$_id', 8, -1] } } },
    ]);
    return grouped as Array<{ user_id: string }>;
  }

  async findQuestRankUserConversions(
    userId: string,
    startDate: string,
    endDate: string,
  ): Promise<QuestRankUserConversionsResult> {
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(userId),
    });
    const conversion = await this.conversionModel
      .find({
        ...buildApprovedUserConversionsFilter(userId),
        datetime_conversion: {
          $gte: new Date(startDate),
          $lte: new Date(endDate),
        },
      })
      .lean();
    return {
      username: user?.username || '',
      email: user?.email || '',
      conversions: (conversion || []) as unknown as Array<
        Record<string, unknown>
      >,
    };
  }

  async findPublishedQuestCoveringRange(
    startDate: string,
    endDate: string,
  ): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel
      .findOne(
        questCoveringRangeFilter(startDate, endDate, { questType: 'ggq' }),
      )
      .sort({ start_date: -1, _id: -1 })
      .lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async findTaskV2QuestRankRows(
    questId: string,
    userId?: string,
  ): Promise<Array<Record<string, unknown>>> {
    return this.pointModel.aggregate(
      buildTaskV2QuestRankPipeline(questId, userId) as any[],
    );
  }

  async findLegacyExtraPointOffers(
    hiddenOfferIds: readonly string[],
  ): Promise<LegacyQuestExtraOffer[]> {
    const hiddenObjectIds = hiddenOfferIds
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));
    const offers = await this.offerModel
      .find({
        extra_point: { $gt: 1 },
        ...ACTIVE_OFFER_FILTER,
        ...(hiddenObjectIds.length > 0
          ? { _id: { $nin: hiddenObjectIds } }
          : {}),
      } as any)
      .select('merchant_id extra_point')
      .lean();
    return offers as unknown as LegacyQuestExtraOffer[];
  }

  async findLegacyQuestRankParts(input: {
    startDate: string;
    endDate: string;
    extraOffer: readonly LegacyQuestExtraOffer[];
    userId?: string;
  }): Promise<LegacyQuestRankParts> {
    const filter = input.userId
      ? {
          user_id: new Types.ObjectId(input.userId),
          type: 'add',
          conversion_id: { $ne: null },
          action: { $ne: PURCHASE_BALANCE_ONLY_ACTION },
        }
      : {
          type: 'add',
          conversion_id: { $ne: null },
          action: { $ne: PURCHASE_BALANCE_ONLY_ACTION },
        };

    const extraPointReference = await this.pointModel.aggregate([
      {
        $match: {
          action: 'referral',
          type: 'add',
          createdAt: {
            $gte: new Date(input.startDate),
            $lte: new Date(input.endDate),
          },
        },
      },
      {
        $group: {
          _id: '$user_id',
          totalExtraPoints: { $sum: '$point' },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
    ]);

    const extraPointsLogic =
      input.extraOffer.length > 0
        ? {
            $sum: input.extraOffer.map((offer) => ({
              $cond: [
                { $in: [offer.merchant_id, '$unique_merchants'] },
                offer.extra_point,
                0,
              ],
            })),
          }
        : 0;

    const pointsList = await this.pointModel.aggregate([
      { $match: filter },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: 'user_id',
        },
      },
      { $unwind: '$user_id' },
      {
        $lookup: {
          from: 'conversions',
          localField: 'conversion_id',
          foreignField: 'conversion_id',
          as: 'conversion_id',
        },
      },
      {
        $unwind: {
          path: '$conversion_id',
        },
      },
      {
        $match: {
          $or: [
            {
              'conversion_id.datetime_conversion': {
                $gte: new Date(input.startDate),
                $lte: new Date(input.endDate),
              },
            },
          ],
        },
      },
      {
        $group: {
          _id: '$user_id._id',
          user_id: { $first: '$user_id._id' },
          username: { $first: '$user_id.username' },
          email: { $first: '$user_id.email' },
          point: { $sum: '$point' },
          unique_merchants: { $addToSet: '$conversion_id.merchant_id' },
          conversion: {
            $addToSet: {
              currencyOld: '$conversion_id.currency',
              currency: 'THB',
              totalSaleAmount: '$point',
              items: [],
              rate: 1,
              saleAmount: '$point',
              merchant_id: '$conversion_id.merchant_id',
            },
          },
        },
      },
      {
        $addFields: {
          extra_point_received: extraPointsLogic,
          point: { $add: ['$point', extraPointsLogic] },
        },
      },
      {
        $addFields: {
          point: {
            $cond: {
              if: { $gte: ['$point', 300] },
              then: { $add: ['$point', 50] },
              else: '$point',
            },
          },
          bonus_over_300_received: {
            $cond: {
              if: { $gte: ['$point', 300] },
              then: 50,
              else: 0,
            },
          },
        },
      },
    ]);

    const addPointSocial = await this.pointModel.aggregate([
      {
        $match: {
          action: { $regex: '^reward_quest_social' },
          type: 'add',
          updatedAt: {
            $gte: new Date(input.startDate),
            $lte: new Date(input.endDate),
          },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: 'user_id',
        },
      },
      { $unwind: '$user_id' },
      {
        $group: {
          _id: '$user_id._id',
          user_id: { $first: '$user_id._id' },
          username: { $first: '$user_id.username' },
          email: { $first: '$user_id.email' },
          totalAddPointSocial: { $sum: '$point' },
        },
      },
    ]);

    return {
      extraPointReference,
      pointsList,
      addPointSocial,
    };
  }

  async findLatestPointConversionDate(): Promise<Date | null> {
    const latestPointConversion = await this.pointModel.aggregate([
      {
        $match: {
          type: 'add',
          conversion_id: { $ne: null },
        },
      },
      {
        $lookup: {
          from: 'conversions',
          localField: 'conversion_id',
          foreignField: 'conversion_id',
          as: 'conversion',
        },
      },
      { $unwind: '$conversion' },
      {
        $group: {
          _id: null,
          latestConversionDate: { $max: '$conversion.datetime_conversion' },
        },
      },
    ]);
    return latestPointConversion?.[0]?.latestConversionDate ?? null;
  }

  async findLiveQuestById(
    id: string,
    now: Date,
  ): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel
      .findOne({
        ...activeQuestFilter(now),
        _id: new Types.ObjectId(id),
      })
      .lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async findQuestById(id: string): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel.findById(new Types.ObjectId(id)).lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async findQuestByIdForAdminLeaderboard(
    id: string,
    includeOfferCountries: boolean,
  ): Promise<Record<string, unknown> | null> {
    const questQuery = this.questModel.findById(new Types.ObjectId(id));
    if (includeOfferCountries) {
      questQuery.populate({
        path: 'tasks.offer',
        select: 'countries_iso countries',
      });
    }
    const quest = await questQuery.lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async findQuestRankPayoutConversions(
    questId: string,
    userIds: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    const userObjectIds = userIds
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));
    const conversions = await this.conversionModel
      .find({
        offer_name: 'reward_conversion_quest',
        quest_synthetic_reward: true,
        conversion_status: 'approved',
        $or: [
          { adv_sub3: questId },
          ...(userObjectIds.length > 0
            ? [{ user_id: { $in: userObjectIds } }]
            : []),
        ],
      })
      .lean();
    return conversions as unknown as Array<Record<string, unknown>>;
  }

  async findQuestByIdWithOffers(
    id: string,
  ): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel
      .findById(new Types.ObjectId(id))
      .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
      .lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async aggregateDeeplinkSummaries(
    taskKeys: ReadonlyArray<{ offer_id: number; merchant_id: number }>,
  ): Promise<DeeplinkSummaryRow[]> {
    const summaries = await this.deeplinkModel.aggregate([
      {
        $match: {
          $or: [...taskKeys],
        },
      },
      {
        $project: {
          offer_id: 1,
          merchant_id: 1,
          deeplink: 1,
          latest_click: { $max: '$click_date' },
        },
      },
      {
        $sort: { latest_click: -1 },
      },
      {
        $group: {
          _id: { offer_id: '$offer_id', merchant_id: '$merchant_id' },
          generated_count: { $sum: 1 },
          latest_click: { $max: '$latest_click' },
          sample_deeplink: { $first: '$deeplink' },
        },
      },
    ]);
    return summaries as DeeplinkSummaryRow[];
  }

  async findActiveOffersByIds(
    offerIds: readonly string[],
  ): Promise<Array<Record<string, unknown>>> {
    if (offerIds.length === 0) return [];
    const brandOfferIds = offerIds.map((id) => new Types.ObjectId(id));
    const offers = await this.offerModel
      .find({
        _id: { $in: brandOfferIds },
        ...ACTIVE_OFFER_FILTER,
      } as any)
      .lean();
    return offers as unknown as Array<Record<string, unknown>>;
  }

  async findActiveMembershipTierIds(
    tierIds: readonly string[],
    session?: unknown,
  ): Promise<string[]> {
    if (tierIds.length === 0) return [];
    const objectIds = tierIds.map((tierId) => new Types.ObjectId(tierId));
    const rows = await this.membershipTierModel
      .find(
        { _id: { $in: objectIds }, is_active: true },
        { _id: 1 },
        session ? { session: session as ClientSession } : {},
      )
      .lean();
    return rows.map((row) =>
      String((row as { _id: unknown })._id).toLowerCase(),
    );
  }

  private revisionClause(
    field: 'campaign_revision' | 'config_revision',
    expected: number,
    currentUndefined: boolean,
  ): Record<string, unknown> {
    return currentUndefined && expected === 0
      ? {
          $or: [{ [field]: 0 }, { [field]: { $exists: false } }],
        }
      : { [field]: expected };
  }

  private questMutationFilter(
    questId: Types.ObjectId,
    clauses: Array<Record<string, unknown>>,
  ): Record<string, unknown> {
    const filter: Record<string, unknown> = { _id: questId };
    const orClauses: unknown[][] = [];
    for (const clause of clauses) {
      if (Array.isArray(clause.$or)) {
        orClauses.push(clause.$or as unknown[]);
      } else {
        Object.assign(filter, clause);
      }
    }
    if (orClauses.length === 1) filter.$or = orClauses[0];
    if (orClauses.length > 1) {
      filter.$and = orClauses.map(($or) => ({ $or }));
    }
    return filter;
  }

  async updateQuestTasks(
    input: UpdateQuestTasksStoreInput,
  ): Promise<Record<string, unknown> | null> {
    const revisionFilter = input.currentConfigRevisionUndefined
      ? {
          $or: [
            { config_revision: 0 },
            { config_revision: { $exists: false } },
          ],
        }
      : { config_revision: input.expectedRevision };
    const filter: Record<string, unknown> = {
      _id: new Types.ObjectId(input.questId),
    };
    if (input.currentConfigRevisionUndefined) {
      filter.$and = [revisionFilter];
    } else {
      Object.assign(filter, revisionFilter);
    }
    if (input.economicChange) {
      if (input.questStarted) {
        const openWindowFence = {
          $or: [
            { end_date: { $exists: false } },
            { end_date: null },
            { end_date: { $gt: input.now } },
          ],
        };
        if (Array.isArray(filter.$and)) {
          (filter.$and as unknown[]).push(openWindowFence);
        } else {
          filter.$and = [openWindowFence];
        }
      } else {
        filter.start_date = { $gt: input.now };
      }
      if (input.requireDraftPublication) {
        filter.publication_status = 'draft';
      }
      if (input.requireUnfrozenTaskV2) {
        const noStateFence = {
          $or: [
            { task_v2_state_frozen_at: { $exists: false } },
            { task_v2_state_frozen_at: null },
          ],
        };
        if (Array.isArray(filter.$and)) {
          (filter.$and as unknown[]).push(noStateFence);
        } else {
          filter.$or = noStateFence.$or;
        }
      }
    }

    const updatedQuest = await this.questModel
      .findOneAndUpdate(
        filter,
        { $set: input.patch, $inc: { config_revision: 1 } },
        {
          returnDocument: 'after',
          ...(input.session ? { session: input.session as ClientSession } : {}),
        },
      )
      .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
      .lean();
    return updatedQuest as unknown as Record<string, unknown> | null;
  }

  async mirrorActiveQuestExtraPoints(
    input: MirrorActiveQuestExtraPointsInput,
  ): Promise<void> {
    const resetObjectIds = input.resetOfferIds.map(
      (id) => new Types.ObjectId(id),
    );
    const sessionOpt = input.session
      ? { session: input.session as ClientSession }
      : {};
    await this.offerModel.updateMany(
      { _id: { $in: resetObjectIds } },
      { $set: { extra_point: 1 } },
      sessionOpt,
    );

    if (input.activeOfferPoints.length === 0) return;
    await this.offerModel.bulkWrite(
      input.activeOfferPoints.map((entry) => ({
        updateOne: {
          filter: { _id: new Types.ObjectId(entry.offerId) },
          update: { $set: { extra_point: entry.extraPoint } },
        },
      })),
      sessionOpt,
    );
  }

  async updateQuestRewards(
    input: UpdateQuestRewardsStoreInput,
  ): Promise<Record<string, unknown> | null> {
    const clauses: Array<Record<string, unknown>> = [
      this.revisionClause(
        'config_revision',
        input.expectedRevision,
        input.currentConfigRevisionUndefined,
      ),
      input.rewardQuestStarted
        ? {
            $or: [
              { end_date: { $exists: false } },
              { end_date: null },
              { end_date: { $gt: input.now } },
            ],
          }
        : { start_date: { $gt: input.now } },
    ];
    if (input.requireDraftPublication) {
      clauses.push({ publication_status: 'draft' });
    }
    if (input.requireUnfrozenTaskV2) {
      clauses.push({
        $or: [
          { task_v2_state_frozen_at: { $exists: false } },
          { task_v2_state_frozen_at: null },
        ],
      });
    }
    const updated = await this.questModel
      .findOneAndUpdate(
        this.questMutationFilter(new Types.ObjectId(input.questId), clauses),
        {
          $set: input.patch,
          $inc: { config_revision: 1 },
        },
        {
          returnDocument: 'after',
          ...(input.session ? { session: input.session as ClientSession } : {}),
        },
      )
      .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
      .lean();
    return updated as unknown as Record<string, unknown> | null;
  }

  async findStoredQuestType(questId: string): Promise<unknown> {
    const row = await this.questModel
      .findOne({ _id: new Types.ObjectId(questId) })
      .select('quest_type')
      .lean();
    return (row as { quest_type?: unknown } | null)?.quest_type ?? null;
  }

  async findOverlappingQuest(input: {
    startDate: Date;
    endDate: Date;
    excludeQuestId: string;
    questType: 'ggq' | 'sponsor';
  }): Promise<{ name?: unknown } | null> {
    const scope = questWindowOverlapScope(input.questType);
    if (!scope) return null;
    const overlapping = await this.questModel
      .findOne(
        overlappingQuestFilter(input.startDate, input.endDate, {
          excludeQuestId: new Types.ObjectId(input.excludeQuestId),
          scope,
        }),
      )
      .lean();
    return overlapping as { name?: unknown } | null;
  }

  async findQuestForCampaignWrite(
    questId: string,
  ): Promise<Record<string, unknown> | null> {
    const existingQuest = await this.questModel.findById(
      new Types.ObjectId(questId),
    );
    if (!existingQuest) return null;
    const record = (existingQuest.toObject?.() ?? {
      ...existingQuest,
    }) as unknown as Record<string, unknown>;
    for (const revisionField of [
      'campaign_revision',
      'config_revision',
    ] as const) {
      if (
        (
          existingQuest as { $isDefault?: (field: string) => boolean }
        ).$isDefault?.(revisionField)
      ) {
        delete record[revisionField];
      }
    }
    return record;
  }

  async updateQuestCampaign(
    input: UpdateQuestCampaignStoreInput,
  ): Promise<Record<string, unknown> | null> {
    const clauses: Array<Record<string, unknown>> = [
      this.revisionClause(
        'campaign_revision',
        input.expectedRevision,
        input.currentCampaignRevisionUndefined,
      ),
    ];
    if (input.campaignEconomicChange) {
      clauses.push(
        this.revisionClause(
          'config_revision',
          input.expectedConfigRevision,
          input.currentConfigRevisionUndefined,
        ),
      );
      clauses.push({ start_date: { $gt: input.now } });
      if (input.requireDraftPublication) {
        clauses.push({ publication_status: 'draft' });
      }
    }
    if (input.taskV2EconomicChange) {
      clauses.push({
        $or: [
          { task_v2_state_frozen_at: { $exists: false } },
          { task_v2_state_frozen_at: null },
        ],
      });
    }
    const increment = input.campaignEconomicChange
      ? { campaign_revision: 1, config_revision: 1 }
      : { campaign_revision: 1 };
    const saved = await this.questModel.findOneAndUpdate(
      this.questMutationFilter(new Types.ObjectId(input.questId), clauses),
      { $set: input.patch, $inc: increment },
      {
        returnDocument: 'after',
        ...(input.session ? { session: input.session as ClientSession } : {}),
      },
    );
    return saved as unknown as Record<string, unknown> | null;
  }

  async closeQuest(
    questId: string,
    expectedCampaignRevision: number,
  ): Promise<Record<string, unknown> | null> {
    const updated = await this.questModel
      .findOneAndUpdate(
        this.questMutationFilter(new Types.ObjectId(questId), [
          this.revisionClause(
            'campaign_revision',
            expectedCampaignRevision,
            true,
          ),
          { publication_status: { $ne: 'draft' } },
          { status: { $ne: 'close' } },
        ]),
        {
          $set: { status: 'close' },
          $inc: { campaign_revision: 1 },
        },
        { returnDocument: 'after' },
      )
      .lean();
    return updated as unknown as Record<string, unknown> | null;
  }

  async findLiveQuests(): Promise<Array<Record<string, unknown>>> {
    const quests = await this.questModel
      .find(activeQuestFilter())
      .sort({ start_date: -1, _id: -1 })
      .lean();
    return quests as unknown as Array<Record<string, unknown>>;
  }

  async findOpenGgqQuestWithOffers(): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel
      .findOne(activeQuestFilter(new Date(), { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .populate({ path: 'tasks.offer', select: PUBLIC_QUEST_TASK_OFFER_SELECT })
      .lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async loadLinkedBrandNames(
    offers: Iterable<unknown>,
  ): Promise<LinkedBrandNames> {
    return loadLinkedBrandNames(this.brandModel, offers);
  }

  async findAllQuestsWithOffers(): Promise<Array<Record<string, unknown>>> {
    const quests = await this.questModel
      .find({})
      .populate({ path: 'tasks.offer', select: QUEST_TASK_OFFER_SELECT })
      .lean();
    return quests as unknown as Array<Record<string, unknown>>;
  }

  async findOpenGgqQuest(): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel
      .findOne(activeQuestFilter(new Date(), { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async findSocialRewardsByUser(
    userId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const socialRewards = await this.socialRewardModel
      .find({
        user_id: new Types.ObjectId(userId),
      })
      .lean();
    return socialRewards as unknown as Array<Record<string, unknown>>;
  }

  async findReconciledOpenGgqQuest(): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel
      .findOne({
        $and: [
          activeQuestFilter(new Date(), { questType: 'ggq' }),
          {
            $or: [
              { reward_model: { $exists: false } },
              { reward_model: 'legacy_v1' },
            ],
          },
        ],
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
      })
      .sort({ start_date: -1, _id: -1 })
      .lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async upsertSocialReward(input: {
    userId: string;
    questId: string;
    type: string;
    action: string;
    payoutKey: string;
  }): Promise<Record<string, unknown> | null> {
    const socialReward = await this.socialRewardModel.findOneAndUpdate(
      { legacy_payout_key: input.payoutKey },
      {
        $setOnInsert: {
          user_id: new Types.ObjectId(input.userId),
          quest_id: new Types.ObjectId(input.questId),
          reward_status: false,
          type: input.type,
          action: input.action,
          legacy_payout_key: input.payoutKey,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
    return (socialReward?.toObject?.() ?? socialReward) as unknown as Record<
      string,
      unknown
    > | null;
  }

  async findSocialRewardByIdAndUser(
    id: string,
    userId: string,
  ): Promise<Record<string, unknown> | null> {
    const socialReward = await this.socialRewardModel.findOne({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    });
    return socialReward as unknown as Record<string, unknown> | null;
  }

  async findReconciledQuestById(
    questId: string,
  ): Promise<Record<string, unknown> | null> {
    const quest = await this.questModel
      .findOne({
        _id: new Types.ObjectId(questId),
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        $or: [
          { reward_model: { $exists: false } },
          { reward_model: 'legacy_v1' },
        ],
      })
      .lean();
    return quest as unknown as Record<string, unknown> | null;
  }

  async countCompletedSocialRewards(
    questId: string,
    userId: string,
  ): Promise<number> {
    return this.socialRewardModel.countDocuments({
      quest_id: new Types.ObjectId(questId),
      user_id: new Types.ObjectId(userId),
      reward_status: true,
    });
  }

  async claimSocialRewardIfUnclaimed(input: {
    id: string;
    userId: string;
    payoutKey: string;
  }): Promise<Record<string, unknown> | null> {
    const idObj = new Types.ObjectId(input.id);
    const userObj = new Types.ObjectId(input.userId);
    const result = await this.socialRewardModel.findOneAndUpdate(
      {
        _id: idObj,
        user_id: userObj,
        legacy_payout_key: input.payoutKey,
        reward_status: false,
      },
      {
        $set: {
          reward_status: true,
        },
      },
      { returnDocument: 'after' },
    );
    if (!result) {
      const winner = await this.socialRewardModel.findOne({
        _id: idObj,
        user_id: userObj,
        legacy_payout_key: input.payoutKey,
        reward_status: true,
      });
      if (winner) return winner as unknown as Record<string, unknown>;
      throw new HttpException('Social reward claim changed concurrently', 409);
    }
    return result as unknown as Record<string, unknown>;
  }

  async findPublishedQuests(): Promise<Array<Record<string, unknown>>> {
    const quests = await this.questModel
      .find({ publication_status: { $ne: 'draft' } })
      .lean();
    return quests as unknown as Array<Record<string, unknown>>;
  }

  async findQuestEndTRoundConversions(
    startDate: string,
    endDate: string,
    countrySet: AdminCountrySet,
  ): Promise<Array<Record<string, unknown>>> {
    const conversions = await this.conversionModel
      .find(
        mergeMarketScope(
          {
            offer_name: 'reward_conversion_quest',
            adv_sub2: `Reward Quest ${startDate} - ${endDate}`,
          },
          countrySet,
        ),
      )
      .sort({ createdAt: 1 })
      .lean();
    return conversions as unknown as Array<Record<string, unknown>>;
  }

  async userIdsInMarketScope(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
  ): Promise<Set<string>> {
    const objectIds = [
      ...new Set(userIds.filter((id) => Types.ObjectId.isValid(id))),
    ].map((id) => new Types.ObjectId(id));
    if (objectIds.length === 0) return new Set();
    const users = await this.userModel
      .find(mergeMarketScope({ _id: { $in: objectIds } }, countrySet))
      .select('_id')
      .lean();
    return new Set(users.map((user) => String(user._id)));
  }
}

export function mongoPointStoreAdapterFromLegacyArgs(
  args: readonly unknown[],
): MongoPointStoreAdapter {
  return new MongoPointStoreAdapter(
    args[0] as Model<User>,
    args[1] as Model<Point>,
    args[2] as Model<Conversion>,
    args[3] as Model<Offer>,
    args[5] as Model<Quest>,
    args[6] as Model<SocialReward>,
    args[7] as Model<Deeplink>,
    args[8] as Model<MembershipTier>,
    args[16] as Model<Brand> | undefined,
  );
}

export function mongoPointStoreAdapterFromLegacyFields(target: {
  userModel?: unknown;
  pointModel?: unknown;
  conversionModel?: unknown;
  offerModel?: unknown;
  questModel?: unknown;
  socialRewardModel?: unknown;
  deeplinkModel?: unknown;
  membershipTierModel?: unknown;
  brandModel?: unknown;
}): MongoPointStoreAdapter {
  return new MongoPointStoreAdapter(
    target.userModel as Model<User>,
    target.pointModel as Model<Point>,
    target.conversionModel as Model<Conversion>,
    target.offerModel as Model<Offer>,
    target.questModel as Model<Quest>,
    target.socialRewardModel as Model<SocialReward>,
    target.deeplinkModel as Model<Deeplink>,
    target.membershipTierModel as Model<MembershipTier>,
    target.brandModel as Model<Brand> | undefined,
  );
}

export const POINT_STORE_PORT_PROVIDER: FactoryProvider<PointStorePort> = {
  provide: PointStorePort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    pointModel: Model<Point> | undefined,
    conversionModel: Model<Conversion> | undefined,
    offerModel: Model<Offer> | undefined,
    questModel: Model<Quest> | undefined,
    socialRewardModel: Model<SocialReward> | undefined,
    deeplinkModel: Model<Deeplink> | undefined,
    membershipTierModel: Model<MembershipTier> | undefined,
    brandModel: Model<Brand> | undefined,
  ) => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresPointStoreAdapter(pool);
    }
    const missingModels = [
      ['User', userModel],
      ['Point', pointModel],
      ['Conversion', conversionModel],
      ['Offer', offerModel],
      ['Quest', questModel],
      ['SocialReward', socialRewardModel],
      ['Deeplink', deeplinkModel],
      ['MembershipTier', membershipTierModel],
    ].filter(([, model]) => !model);
    if (missingModels.length > 0) {
      throw new Error(
        `PointStorePort requires Mongoose models in mongo mode: missing ${missingModels
          .map(([name]) => name)
          .join(', ')}`,
      );
    }
    return new MongoPointStoreAdapter(
      userModel!,
      pointModel!,
      conversionModel!,
      offerModel!,
      questModel!,
      socialRewardModel!,
      deeplinkModel!,
      membershipTierModel!,
      brandModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Point.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(SocialReward.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(MembershipTier.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
  ],
};
