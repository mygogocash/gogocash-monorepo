import {
  HttpException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { User } from 'src/user/schemas/user.schema';
import { Model, Types } from 'mongoose';
import { Point } from './schemas/point.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { convertToTHB } from 'src/utils/helper';
import { GroupedConversion } from './interface/point.interface';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  affSub1ForUserId,
  buildApprovedUserConversionsFilter,
} from 'src/withdraw/conversion-user-id.util';
import { Quest, QuestReward, QuestTask } from './schemas/quest.schema';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { approvedConversionStatusMongoMatchUserScoped } from 'src/common/conversion-status';
import { formatBangkokQuestDate } from './quest-range-containment';
import { effectiveQuestRewardModel } from './quest-task.contract';
import { normalizeHiddenBackupOfferIds } from './quest-hidden-backup-brands';
import { mergeMerchantPriceCatalogue } from '../quest-provisional-score/quest-merchant-bonus-overlay';
import { buildTaskV2QuestRankPipeline } from './quest-task-v2-leaderboard';
import { legacyRankPayoutKey } from 'src/tasks/legacy-reward-identity';
import { activeQuestFilter } from './quest-active-filter';
import { normalizeQuestType } from './quest-type';
import { questCoveringRangeFilter } from './quest-range-containment';
import { QuestProvisionalScoreReadService } from 'src/quest-provisional-score/quest-provisional-score.read.service';
import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { assertQuestVisible } from './quest-geo-scope';
import {
  ACTIVE_OFFER_FILTER,
  NormalizedQuestReward,
  withEffectiveQuestStatus,
} from './quest-service-shared';

/**
 * Conversion fields quest rank reads: the ownership match in
 * `loadQuestRankRows` and the per-currency sale totals in `getQuestRankList`.
 */
const QUEST_RANK_CONVERSION_PROJECTION = {
  user_id: 1,
  aff_sub1: 1,
  conversion_status: 1,
  currency: 1,
  sale_amount: 1,
  conversion_id: 1,
} as const;

@Injectable()
export class QuestLeaderboardService {
  // Keeps the log context these lines carried while they lived in PointService,
  // so existing log searches and alerts keep matching.
  private readonly logger = new Logger('PointService');

  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Point.name) private pointModel: Model<Point>,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Quest.name) private questModel: Model<Quest>,
    @Optional()
    private readonly questProvisionalScore?: QuestProvisionalScoreReadService,
  ) {}

  /**
   * The ranked users' names and approved conversions in the window, in two
   * reads for the whole list instead of two per user (and no unbounded fan-out).
   *
   * The conversion read is `buildApprovedUserConversionsFilter` widened to
   * every ranked user at once, with the same per-branch status predicates.
   * Each row is then handed to the users it would have matched one at a time:
   * by `user_id` when its status passes the tolerant user-scoped match, and by
   * its exact `aff_sub1` when its status passes the exact match. A row matching
   * two users on different fields still counts for both, as before.
   *
   * A group whose `aff_sub1` does not carry a valid id used to throw on
   * `new Types.ObjectId` and fail the whole list; it is now skipped.
   */
  private async loadQuestRankRows(
    rankedUserIds: string[],
    startDate: string,
    endDate: string,
  ) {
    const valid = rankedUserIds.filter((id) => {
      if (Types.ObjectId.isValid(id)) return true;
      this.logger.warn(
        `Quest rank skipped a conversion group with a malformed user id (${JSON.stringify(id)})`,
      );
      return false;
    });
    if (valid.length === 0) return [];

    const hexOf = (id: string) => new Types.ObjectId(id).toHexString();
    const oids = [...new Set(valid.map(hexOf))].map(
      (hex) => new Types.ObjectId(hex),
    );
    const userScopedStatus = approvedConversionStatusMongoMatchUserScoped();
    const exactStatus = approvedConversionStatusMongoMatch();
    const [users, conversions] = await Promise.all([
      this.userModel
        .find({ _id: { $in: oids } }, { username: 1, email: 1 })
        .lean<
          Array<{ _id: Types.ObjectId; username?: string; email?: string }>
        >(),
      this.conversionModel
        .find(
          {
            $or: [
              { user_id: { $in: oids }, conversion_status: userScopedStatus },
              {
                aff_sub1: { $in: oids.map((oid) => affSub1ForUserId(oid)) },
                conversion_status: exactStatus,
              },
            ],
            datetime_conversion: {
              $gte: new Date(startDate),
              $lte: new Date(endDate),
            },
          },
          // Only what the ownership match here and the rank math in
          // getQuestRankList read; the raw rows never leave this service.
          QUEST_RANK_CONVERSION_PROJECTION,
        )
        .lean(),
    ]);

    const requested = new Set(oids.map((oid) => oid.toHexString()));
    const conversionsByUser = new Map<string, typeof conversions>();
    for (const conversion of conversions) {
      const status = conversion.conversion_status as unknown;
      const owners = new Set<string>();
      if (
        conversion.user_id &&
        typeof status === 'string' &&
        userScopedStatus.$in.some((pattern) => pattern.test(status))
      ) {
        owners.add(String(conversion.user_id));
      }
      const affSub1 = conversion.aff_sub1 as unknown;
      if (
        typeof affSub1 === 'string' &&
        affSub1.startsWith('user_id:') &&
        typeof status === 'string' &&
        exactStatus.$in.includes(status)
      ) {
        owners.add(affSub1.slice('user_id:'.length));
      }
      for (const owner of owners) {
        if (!requested.has(owner)) continue;
        const list = conversionsByUser.get(owner) ?? [];
        list.push(conversion);
        conversionsByUser.set(owner, list);
      }
    }
    const userByHex = new Map(users.map((user) => [String(user._id), user]));

    return valid.map((userId) => {
      const hex = hexOf(userId);
      const user = userByHex.get(hex);
      return {
        user_id: userId,
        username: user?.username || '',
        email: user?.email || '',
        conversion: conversionsByUser.get(hex) ?? [],
      };
    });
  }

  async getQuestRankList(
    startDate: string,
    endDate: string,
    userId?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    let filter: Record<string, unknown> = {};
    if (userId) {
      filter = buildApprovedUserConversionsFilter(userId);
    } else {
      // Mirrors buildApprovedUserConversionsFilter: match every stored spelling
      // of approved so quest rank agrees with the withdrawable balance.
      filter = {
        conversion_status: approvedConversionStatusMongoMatch(),
        user_id: { $exists: true, $ne: null },
      };
    }
    filter = mergeMarketScope(filter, access.countrySet);

    if (startDate && endDate) {
      filter['datetime_conversion'] = {
        $gte: new Date(startDate),
        $lte: new Date(endDate),
      };
    }
    const groupedConversion = await this.conversionModel.aggregate([
      {
        $match: filter,
      },
      {
        $group: {
          _id: '$aff_sub1',
          // _id: '$currency',
        },
      },
      {
        $project: {
          user_id: { $substr: ['$_id', 8, -1] },
        },
      },
      // {
      //   $sort: { sale_amount: -1 },
      // },
    ]);
    // console.log('groupedConversion', groupedConversion);

    const listsUserConversion = await this.loadQuestRankRows(
      groupedConversion.map((item) => String(item.user_id ?? '')),
      startDate,
      endDate,
    );
    // console.log('listsUserConversion', listsUserConversion);

    const groupedByCurrency: GroupedConversion[] = await Promise.all(
      listsUserConversion.map(async (item) => {
        const group: Record<string, any> = {};

        for (const conv of item.conversion) {
          const currency = conv.currency;
          if (!group[currency]) {
            group[currency] = {
              currencyOld: currency,
              currency: currency,
              totalSaleAmount: 0,
              items: [],
              rate: 0,
              saleAmount: 0,
            };
          }
          if (currency === 'THB') {
            group[currency].totalSaleAmount += conv.sale_amount || 0;
            group[currency].rate = 1;
            group[currency].saleAmount += conv.sale_amount || 0;
            group[currency].currencyOld = 'THB';
            group[currency].currency = 'THB';
          } else if (currency === 'USD') {
            const converted = await convertToTHB(
              currency,
              conv.sale_amount || 0,
            );
            group[currency].saleAmount += conv.sale_amount || 0;
            group[currency].totalSaleAmount += converted.amount || 0;
            group[currency].rate = converted.exchangeRate || 0;
            group[currency].currencyOld = 'USD';
            group[currency].currency = 'THB';
          } else {
            // Ingest normalization (involve/conversion-currency-normalization)
            // prices every conversion to THB/USD before persist, so only a
            // legacy row that predates it can land here. Alert and exclude it
            // explicitly — this used to fall through silently and value the
            // row at ZERO in the quest rank.
            this.logger.error(
              `Quest rank valuation skipped conversion ${String(
                conv.conversion_id ?? 'unknown',
              )}: unsupported ledger currency ${currency}`,
            );
            delete group[currency];
          }
          // group[currency].items.push(conv);
        }
        return {
          ...item,
          point: Object.values(group).reduce(
            (sum, conv) => sum + (conv.totalSaleAmount || 0),
            0,
          ),
          conversion: Object.values(group),
        };
      }),
    );
    // console.log('groupedByCurrency', groupedByCurrency);
    const sortedData = groupedByCurrency.sort((a, b) => {
      const totalA = a.conversion.reduce(
        (sum, conv) => sum + (conv.totalSaleAmount || 0),
        0,
      );
      const totalB = b.conversion.reduce(
        (sum, conv) => sum + (conv.totalSaleAmount || 0),
        0,
      );
      return totalB - totalA; // Sort in descending order
    });
    return sortedData;
  }

  async getMyQuestRankList(
    userId: string,
    startDate?: string,
    endDate?: string,
  ) {
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(userId) }, { _id: 1 })
      .lean<{ _id: Types.ObjectId }>();
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    const conversion = await this.getQuestRankList(startDate, endDate, userId);
    const myConversion = conversion.find((item) => item.user_id === userId);
    return {
      ...myConversion,
      rank: conversion.findIndex((item) => item.user_id === userId) + 1,
    };
  }

  async getQuestRankListOfPoint(
    startDate: string,
    endDate: string,
    userId?: string,
  ) {
    // Reward-model branch (L1): task_v2 awards use conversion_id: 0 and are
    // dropped by the legacy $lookup/$unwind. Route them through the ledger
    // prefix path. legacy_v1 stays on the APPEND-ONLY aggregation below —
    // do not refactor that body; it feeds frozen payout manifests.
    const coveringQuest = (await this.findPublishedQuestCoveringRange(
      startDate,
      endDate,
    )) as (Partial<Quest> & { _id?: unknown; reward_model?: string }) | null;
    if (
      coveringQuest &&
      this.questProvisionalScore?.shouldServeProjection(coveringQuest)
    ) {
      return this.questProvisionalScore.leaderboard(coveringQuest, userId);
    }
    if (
      coveringQuest &&
      effectiveQuestRewardModel(coveringQuest.reward_model) === 'task_v2'
    ) {
      return this.getTaskV2QuestRankListOfPoint(
        String(coveringQuest._id),
        userId,
      );
    }

    if (!coveringQuest) {
      // A miss here is usually a date seam, not an absent quest: the route
      // carries Bangkok day strings and this path degrades to the legacy
      // aggregation, which serves a different number than the quest's own
      // scoring projection. Say it out loud — the fallback used to be silent.
      this.logger.warn(
        `quest_leaderboard_covering_quest_miss start=${startDate} end=${endDate}`,
      );
    }

    let filter = {};
    if (userId) {
      filter = {
        user_id: new Types.ObjectId(userId),
        type: 'add',
        conversion_id: { $ne: null },
      };
    } else {
      filter = {
        type: 'add',
        conversion_id: { $ne: null },
      };
    }
    const extraOffer = await this.getQuestExtraPointTasksForRange(
      startDate,
      endDate,
    );

    const extraPointReference = await this.pointModel.aggregate([
      {
        $match: {
          action: 'referral',
          type: 'add',
          createdAt: {
            $gte: new Date(startDate),
            $lte: new Date(endDate),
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
      { $unwind: '$user' }, // แตก array user ออกมา
    ]);
    // console.log('extraPointReference', extraPointReference);
    const extraPointsLogic =
      extraOffer.length > 0
        ? {
            $sum: extraOffer.map((offer) => ({
              $cond: [
                { $in: [offer.merchant_id, '$unique_merchants'] }, // ถ้า User เคยซื้อร้านนี้
                offer.extra_point, // ให้แต้มพิเศษ (ครั้งเดียว)
                0, // ถ้าไม่เคย ให้ 0
              ],
            })),
          }
        : 0;

    const pointsList = await this.pointModel.aggregate([
      {
        $match: filter,
      },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: 'user_id',
        },
      },
      {
        $unwind: '$user_id',
      },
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
          // preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          $or: [
            {
              'conversion_id.datetime_conversion': {
                $gte: new Date(startDate),
                $lte: new Date(endDate),
              },
            },
            // { conversion_id: { $eq: null } },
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
          // 🟢 พระเอกอยู่ตรงนี้: เก็บ merchant_id ทั้งหมดที่ User เคยซื้อแบบไม่ซ้ำลง Array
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
          // conversion: { $push: '$conversion_id' },
        },
      },
      {
        $addFields: {
          // ใช้ logic ที่เราสร้างไว้ข้างบน มาเช็คกับ array $unique_merchants
          extra_point_received: extraPointsLogic,

          // เอาแต้มพื้นฐาน + แต้มพิเศษ
          point: { $add: ['$point', extraPointsLogic] },
        },
      },
      // -------------------------------------------------------------------
      // 🟢 2. เพิ่ม $addFields รอบสองตรงนี้ (เช็คว่าถ้ายอดเกิน 300 ให้บวกอีก 50)
      // -------------------------------------------------------------------
      {
        $addFields: {
          point: {
            $cond: {
              if: { $gte: ['$point', 300] }, // เงื่อนไข: ถ้าแต้มรวมปัจจุบัน มากกว่าหรือเท่ากับ (>=) 300
              then: { $add: ['$point', 50] }, // ถ้าจริง: เอาแต้มปัจจุบัน + 50
              else: '$point', // ถ้าไม่จริง: ใช้แต้มเท่าเดิม ไม่ต้องบวก
            },
          },
          // แถม: สร้างฟิลด์ไว้บอกว่ารายการนี้ได้โบนัส 50 ด้วยไหม (เผื่อใช้ตรวจสอบหรือโชว์ในหน้าเว็บ)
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
          action: { $regex: '^reward_quest_social' }, // ตัวอย่าง: 'reward_quest_social',
          type: 'add',
          updatedAt: {
            $gte: new Date(startDate),
            $lte: new Date(endDate),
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
      {
        $unwind: '$user_id',
      },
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
    // แปลง pointsList เป็น Map เพื่อให้ค้นหา User ได้ไวขึ้น (O(1))
    const pointsMap = new Map();
    // console.log('point', addPointSocial);
    pointsList.forEach((p) => pointsMap.set(p._id.toString(), p));

    // วนลูปรายชื่อคนที่ได้แต้ม Referral
    extraPointReference.forEach((ref) => {
      const userIdStr = ref._id.toString();

      if (pointsMap.has(userIdStr)) {
        // กรณีที่ 1: User มีอยู่ใน pointsList อยู่แล้ว -> เอาแต้มบวกเพิ่มเข้าไป
        const existingUser = pointsMap.get(userIdStr);
        existingUser.point += ref.totalExtraPoints;
        existingUser.extra_point_referral = ref.totalExtraPoints; // เก็บ record ไว้ว่าได้แต้ม referral เท่าไหร่
      } else {
        // กรณีที่ 2: User ไม่เคยมีใน pointsList เลย (ได้แต่แต้ม Referral อย่างเดียว) -> เพิ่มข้อมูลใหม่เข้าไปเลย
        const newUserObj = {
          _id: ref._id,
          user_id: ref._id,
          username: ref.user.username, // ได้มาจาก $lookup ใน extraPointReference
          email: ref.user.email,
          point: ref.totalExtraPoints, // คะแนนรวมมีแค่จาก referral
          extra_point_referral: ref.totalExtraPoints,
          conversion: [], // ไม่มีประวัติการซื้อ
          extra_point_received: 0,
          bonus_over_300_received: 0,
          point_social_reward:
            addPointSocial.find(
              (item) => item._id.toString() === ref._id.toString(),
            )?.totalAddPointSocial || 0, // เพิ่มแต้มจาก Social Reward ถ้ามี
        };

        pointsList.push(newUserObj); // ดันใส่ Array หลัก
      }
    });

    addPointSocial.forEach((social) => {
      const userIdStr = social._id.toString();
      if (pointsMap.has(userIdStr)) {
        const existingUser = pointsMap.get(userIdStr);
        existingUser.point += social.totalAddPointSocial;
        existingUser.point_social_reward = social.totalAddPointSocial; // เก็บ record ไว้ว่าได้แต้มจาก Social Reward เท่าไหร่
      } else {
        const newUserObj = {
          _id: social._id,
          user_id: social._id,
          username: social.username,
          email: social.email,
          point: social.totalAddPointSocial, // คะแนนรวมมีแค่จาก Social Reward
          extra_point_referral: 0,
          conversion: [], // ไม่มีประวัติการซื้อ
          extra_point_received: 0,
          bonus_over_300_received: 0,
          point_social_reward: social.totalAddPointSocial,
        };

        pointsList.push(newUserObj);
      }
    });

    // 4. 🟢 จัดเรียงคะแนน (Sort) ใหม่ทั้งหมด จากมากไปน้อย
    // Mongo does not promise a stable order for equal-score aggregation rows.
    // The legacy reward evidence generator reads this list twice and hashes
    // the rank slice, so an explicit immutable identity tie-breaker prevents
    // false snapshot drift without changing anybody's points. Funded ties
    // remain a hard refuse in legacy-reward-evidence-generator.
    pointsList.sort((a, b) => {
      const pointOrder = Number(b.point) - Number(a.point);
      if (pointOrder !== 0) return pointOrder;

      const aUserId = String(a.user_id ?? a._id);
      const bUserId = String(b.user_id ?? b._id);
      if (aUserId === bUserId) return 0;
      return aUserId < bUserId ? -1 : 1;
    });

    return pointsList;
  }

  // Public leaderboard projection of getQuestRankListOfPoint. SECURITY
  // (prod-readiness F1): the `check-points` route is unauthenticated, so its
  // rows must never expose PII (`email`) or per-user merchant purchase history
  // (`unique_merchants` / `conversion`). Only leaderboard/rank fields are
  // returned — the exact set the customer quest mappers read. Admin analytics
  // (getSpacialPointNextRound, get-quest-all) keep the full shape via
  // getQuestRankListOfPoint directly.
  // Reward-model awareness is inherited from getQuestRankListOfPoint (L1).
  async getPublicQuestLeaderboard(startDate: string, endDate: string) {
    const rows = await this.getQuestRankListOfPoint(startDate, endDate);
    return rows.map((row) => this.toPublicQuestLeaderboardRow(row));
  }

  /**
   * The live quest with this id, or a 404. Same visibility rule as
   * `quests-live`, so a closed or scheduled quest cannot be probed by id.
   */
  private async findLiveQuestById(id: string) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }
    const quest = await this.questModel
      .findOne({
        ...activeQuestFilter(new Date()),
        _id: new Types.ObjectId(id),
      })
      .lean();
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    return quest as Partial<Quest> & { _id?: unknown; reward_model?: string };
  }

  /**
   * Rank rows for ONE named quest.
   *
   * The range-addressed reads resolve "the quest covering these dates" and are
   * pinned to GGQ, because a sponsor quest covering the same dates is usually
   * newer and would take the monthly campaign's board. Naming the quest removes
   * the ambiguity, which is what the quest chooser needs.
   *
   * The legacy_v1 refusal below is not a missing feature, it is the data model:
   * a legacy Point row carries a user, an amount and a time, and NO quest. Two
   * quests running over the same dates therefore share one pool of points by
   * construction, and there is no filter that can separate them. Serving the
   * range board here would print the monthly campaign's numbers under a
   * sponsor's name. task_v2 anchors every award to `quest:<id>:task:…`, which is
   * what makes a per-quest board possible at all.
   */
  private async questRankRowsForQuest(
    quest: Partial<Quest> & { _id?: unknown; reward_model?: string },
    userId?: string,
  ) {
    if (this.questProvisionalScore?.shouldServeProjection(quest)) {
      return this.questProvisionalScore.leaderboard(quest, userId);
    }
    if (effectiveQuestRewardModel(quest.reward_model) === 'task_v2') {
      return this.getTaskV2QuestRankListOfPoint(String(quest._id), userId);
    }
    if (normalizeQuestType((quest as any).quest_type) === 'sponsor') {
      throw new HttpException(
        'This quest scores on legacy_v1, which counts points by date and cannot separate quests that overlap. Set reward_model=task_v2 to give it a leaderboard of its own.',
        409,
      );
    }
    return this.getQuestRankListOfPoint(
      this.formatQuestDate((quest as any).start_date),
      this.formatQuestDate((quest as any).end_date),
      userId,
    );
  }

  /** Public, PII-stripped leaderboard for one named quest. */
  async getQuestLeaderboardForQuest(questId: string) {
    const quest = await this.findLiveQuestById(questId);
    const rows = await this.questRankRowsForQuest(quest);
    return rows.map((row: Record<string, any>) =>
      this.toPublicQuestLeaderboardRow(row),
    );
  }

  /**
   * The signed-in customer's own bundle for one named quest: the same
   * PII-stripped board plus where they stand in it, off one snapshot.
   */
  async getQuestLiveRankBundleForQuest(userId: string, questId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new UnauthorizedException('User not found');
    }
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(userId) }, { _id: 1 })
      .lean<{ _id: Types.ObjectId }>();
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    const quest = await this.findLiveQuestById(questId);
    const rows = await this.questRankRowsForQuest(quest);
    const leaderboard = rows.map((row: Record<string, any>) =>
      this.toPublicQuestLeaderboardRow(row),
    );
    const rankIndex = leaderboard.findIndex(
      (row) => row.user_id?.toString() === userId,
    );
    return {
      leaderboard,
      my_rank:
        rankIndex >= 0
          ? { ...leaderboard[rankIndex], rank: rankIndex + 1 }
          : { rank: 0 },
    };
  }

  /**
   * One authenticated customer read for the visible live Quest route. Keeping
   * leaderboard + My Rank on the same immutable projection snapshot lets the
   * app poll every 30 seconds and refresh on foreground without doubling its
   * rank-related HTTP request budget. The leaderboard remains PII-stripped.
   */
  async getQuestLiveRankBundle(
    userId: string,
    startDate: string,
    endDate: string,
  ) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new UnauthorizedException('User not found');
    }
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(userId) }, { _id: 1 })
      .lean<{ _id: Types.ObjectId }>();
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const rows = await this.getQuestRankListOfPoint(startDate, endDate);
    const leaderboard = rows.map((row) =>
      this.toPublicQuestLeaderboardRow(row),
    );
    const rankIndex = leaderboard.findIndex(
      (row) => row.user_id?.toString() === userId,
    );
    return {
      leaderboard,
      my_rank:
        rankIndex >= 0
          ? { ...leaderboard[rankIndex], rank: rankIndex + 1 }
          : { rank: 0 },
    };
  }

  // Reward-model awareness is inherited from getQuestRankListOfPoint (L1).
  async getMyQuestRankListOfPoint(
    userId: string,
    startDate: string,
    endDate: string,
  ) {
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(userId) }, { _id: 1 })
      .lean<{ _id: Types.ObjectId }>();
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    const conversion = await this.getQuestRankListOfPoint(
      startDate,
      endDate,
      // userId,
    );
    const rank =
      conversion.findIndex((item) => item.user_id?.toString() === userId) + 1;
    const myConversion = conversion.find((item) => {
      return item.user_id?.toString() === userId;
    });
    return {
      ...myConversion,
      rank,
    };
  }

  private toPublicQuestLeaderboardRow(row: Record<string, any>) {
    return {
      _id: row._id,
      user_id: row.user_id,
      username: row.username ?? '',
      point: row.point ?? 0,
      extra_point_received: row.extra_point_received ?? 0,
      extra_point_referral: row.extra_point_referral ?? 0,
      point_social_reward: row.point_social_reward ?? 0,
      bonus_over_300_received: row.bonus_over_300_received ?? 0,
    };
  }

  /**
   * Pinned to GGQ. Both callers are money-path — the public leaderboard and
   * the frozen payout manifest — and both take the newest quest covering the
   * range. A sponsor quest covering the same dates would usually be newer, so
   * an unpinned lookup would hand the monthly campaign's leaderboard and
   * payout to a sponsor quest. Sponsor leaderboards are resolved by quest id,
   * never by date range.
   */
  private async findPublishedQuestCoveringRange(
    startDate: string,
    endDate: string,
  ) {
    return this.questModel
      .findOne(
        questCoveringRangeFilter(startDate, endDate, { questType: 'ggq' }),
      )
      .sort({ start_date: -1, _id: -1 })
      .lean();
  }

  private async getTaskV2QuestRankListOfPoint(
    questId: string,
    userId?: string,
  ) {
    return this.pointModel.aggregate(
      buildTaskV2QuestRankPipeline(questId, userId) as any[],
    );
  }

  private formatQuestDate(value: Date | string): string {
    return formatBangkokQuestDate(value);
  }

  private shouldUseLatestAvailableLeaderboardFallback(): boolean {
    return process.env.NODE_ENV !== 'production';
  }

  private questMonthRangeForDate(value: Date | string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;

    const start = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
    );
    const end = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    );

    return {
      startDate: this.formatQuestDate(start),
      endDate: this.formatQuestDate(end),
    };
  }

  private async getLatestAvailableQuestLeaderboardRange() {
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

    return this.questMonthRangeForDate(
      latestPointConversion?.[0]?.latestConversionDate,
    );
  }

  private rewardForRank(
    rewards: Array<Partial<QuestReward>> | undefined,
    rank: number,
  ): NormalizedQuestReward {
    const reward = (rewards ?? []).find((item) => Number(item.rank) === rank);
    return {
      rank,
      reward: Number(reward?.reward ?? 0),
      currency: (reward?.currency || 'THB').toUpperCase(),
    };
  }

  private async getQuestExtraPointTasksForRange(
    startDate: string,
    endDate: string,
  ): Promise<Array<{ merchant_id: number; extra_point: number }>> {
    const quest = await this.findPublishedQuestCoveringRange(
      startDate,
      endDate,
    );

    const questTasks = ((quest as any)?.tasks ?? [])
      .filter(
        (task: Partial<QuestTask>) =>
          task.enabled !== false &&
          (task.task_type === undefined ||
            task.task_type === 'brand_purchase') &&
          Number(task.points ?? task.extra_point) > 1 &&
          Number.isFinite(Number(task.merchant_id)),
      )
      .sort(
        (a: Partial<QuestTask>, b: Partial<QuestTask>) =>
          Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0),
      )
      .map((task: Partial<QuestTask>) => ({
        merchant_id: Number(task.merchant_id),
        extra_point: Number(task.points ?? task.extra_point),
      }));

    // task_v2 never takes the Offer fallback, with or without stored tasks.
    if (effectiveQuestRewardModel((quest as any)?.reward_model) === 'task_v2') {
      return questTasks;
    }

    // Brands the operator switched off in the Quest editor. The customer
    // catalogue drops the same ids, so what is paid and what is shown stay in
    // step; pricing a hidden brand here would move money for a row nobody saw.
    const hidden = normalizeHiddenBackupOfferIds(
      (quest as any)?.hidden_backup_offer_ids,
    );
    const offers = await this.offerModel
      .find({
        extra_point: { $gt: 1 },
        ...ACTIVE_OFFER_FILTER,
        ...(hidden.length > 0 ? { _id: { $nin: hidden } } : {}),
      } as any)
      .select('merchant_id extra_point')
      .lean();

    // Overlay, not all-or-nothing: a stored task prices its own merchant and
    // every other qualifying offer keeps paying. The previous rule returned
    // `questTasks` whole whenever it was non-empty, which silently dropped
    // offer merchants no task covered.
    return mergeMerchantPriceCatalogue(
      questTasks,
      offers as unknown as { merchant_id: number; extra_point: number }[],
    );
  }

  async getQuestAdminLeaderboard(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new HttpException('Invalid quest id', 400);
    }

    const questQuery = this.questModel.findById(new Types.ObjectId(id));
    if (!isHqCountrySet(access.countrySet)) {
      questQuery.populate({
        path: 'tasks.offer',
        select: 'countries_iso countries',
      });
    }
    const quest = await questQuery.lean();
    if (!quest) {
      throw new HttpException('Quest not found', 404);
    }
    assertQuestVisible(quest, access);

    const startDate = this.formatQuestDate(quest.start_date);
    const endDate = this.formatQuestDate(quest.end_date);
    let sourceStartDate = startDate;
    let sourceEndDate = endDate;
    let dataSource: 'quest_range' | 'latest_available' = 'quest_range';
    const rewardModel = effectiveQuestRewardModel((quest as any).reward_model);
    // task_v2: rank from this quest's ledger prefix only. Never fall back to
    // a conversion-month range from another (likely legacy) quest.
    let leaderboard: Array<Record<string, unknown>> = [];
    if (!isEmptyCountryAssignment(access.countrySet)) {
      const provisional =
        this.questProvisionalScore?.shouldServeProjection(quest) ?? false;
      leaderboard = provisional
        ? await this.questProvisionalScore!.leaderboard(quest)
        : rewardModel === 'task_v2'
          ? await this.getTaskV2QuestRankListOfPoint(String((quest as any)._id))
          : await this.getQuestRankListOfPoint(startDate, endDate);

      if (
        !provisional &&
        rewardModel !== 'task_v2' &&
        leaderboard.length === 0 &&
        this.shouldUseLatestAvailableLeaderboardFallback()
      ) {
        const latestRange =
          await this.getLatestAvailableQuestLeaderboardRange();
        if (
          latestRange &&
          (latestRange.startDate !== startDate ||
            latestRange.endDate !== endDate)
        ) {
          const latestLeaderboard = await this.getQuestRankListOfPoint(
            latestRange.startDate,
            latestRange.endDate,
          );

          if (latestLeaderboard.length > 0) {
            leaderboard = latestLeaderboard;
            sourceStartDate = latestRange.startDate;
            sourceEndDate = latestRange.endDate;
            dataSource = 'latest_available';
          }
        }
      }
    }

    // Worldwide ranks first. Country tokens only drop out-of-scope PII —
    // they must not re-rank. Minting still uses getQuestRankListOfPoint.
    const ranked = leaderboard.map((row: Record<string, unknown>, index) => {
      const rank = index + 1;
      const reward = this.rewardForRank((quest as any).rewards, rank);
      return {
        rank,
        user_id: String(row.user_id ?? row._id ?? ''),
        username: String(row.username ?? ''),
        email: String(row.email ?? ''),
        point: Number(row.point ?? 0),
        extra_point_received: Number(row.extra_point_received ?? 0),
        extra_point_referral: Number(row.extra_point_referral ?? 0),
        point_social_reward: Number(row.point_social_reward ?? 0),
        bonus_over_300_received: Number(row.bonus_over_300_received ?? 0),
        reward: reward.reward,
        currency: reward.currency,
      };
    });
    const payouts = await this.questRankPayoutIndex(
      String((quest as any)._id),
      ranked,
    );
    const data = ranked.map((row) => {
      if (row.reward <= 0) {
        return {
          ...row,
          payout_status: 'not_funded' as const,
          payout_conversion_id: null,
          payout_conversion_number: null,
        };
      }
      const paid = payouts.get(`${row.rank}:${row.user_id}`);
      return {
        ...row,
        payout_status: paid ? ('paid' as const) : ('unpaid' as const),
        payout_conversion_id: paid?.id ?? null,
        payout_conversion_number: paid?.conversionId ?? null,
      };
    });
    const allowedUserIds = await this.userIdsInMarketScope(
      data.map((row) => row.user_id),
      access,
    );

    const effectiveStatus = withEffectiveQuestStatus(quest as any).status;

    return {
      data_source: dataSource,
      empty_range_start_date:
        dataSource === 'latest_available' ? startDate : undefined,
      empty_range_end_date:
        dataSource === 'latest_available' ? endDate : undefined,
      source_start_date: sourceStartDate,
      source_end_date: sourceEndDate,
      quest: {
        _id: String((quest as any)._id),
        start_date: quest.start_date,
        end_date: quest.end_date,
        status: effectiveStatus,
        reward_status: quest.reward_status,
        reward_distribution_mode:
          (quest as any).reward_distribution_mode ?? 'campaign_end',
        reward_distribution_delay_days: Number(
          (quest as any).reward_distribution_delay_days ?? 0,
        ),
        reward_distribution_scheduled_at:
          (quest as any).reward_distribution_scheduled_at ?? null,
        scoring: this.questProvisionalScore?.publicMetadata(quest),
      },
      rewards: [...((quest as any).rewards ?? [])].sort(
        (a: Partial<QuestReward>, b: Partial<QuestReward>) =>
          Number(a.rank ?? 0) - Number(b.rank ?? 0),
      ),
      data:
        allowedUserIds === null
          ? data
          : data.filter((row) => allowedUserIds.has(row.user_id)),
    };
  }

  private async questRankPayoutIndex(
    questId: string,
    rows: Array<{ rank: number; user_id: string; reward: number }>,
  ): Promise<Map<string, { id: string; conversionId: number | null }>> {
    const paid = new Map<string, { id: string; conversionId: number | null }>();
    const funded = rows.filter((row) => row.reward > 0 && row.user_id);
    if (funded.length === 0) return paid;

    const userObjectIds = funded
      .map((row) => row.user_id)
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));
    const conversions = (await this.conversionModel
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
      .lean()) as unknown as Array<Record<string, unknown>>;

    for (const row of funded) {
      let payoutKey: string | null = null;
      try {
        payoutKey = legacyRankPayoutKey(questId, row.user_id, row.rank);
      } catch {
        payoutKey = null;
      }
      const match = conversions.find((conversion) => {
        const userId = String(conversion.user_id ?? '');
        const rank = String(conversion.adv_sub5 ?? '');
        const quest = String(conversion.adv_sub3 ?? '');
        const key = String(conversion.quest_payout_key ?? '');
        if (payoutKey && key === payoutKey) return true;
        return (
          userId === row.user_id &&
          quest === questId &&
          rank === String(row.rank)
        );
      });
      if (match?._id) {
        const conversionId = Number(match.conversion_id);
        paid.set(`${row.rank}:${row.user_id}`, {
          id: String(match._id),
          conversionId: Number.isFinite(conversionId) ? conversionId : null,
        });
      }
    }
    return paid;
  }

  async getMyPointSumEveryMonth(userId: string) {
    const quest = await this.questModel
      .find({ publication_status: { $ne: 'draft' } })
      .lean();
    const rangeDate = quest.map((item) => {
      const start = item.start_date.toISOString().split('T')[0];
      const end = item.end_date.toISOString().split('T')[0];
      return { start, end, sumPoint: 0 };
    });

    const data = rangeDate.map(async (item) => {
      const point = await this.pointModel.aggregate([
        {
          $match: {
            user_id: new Types.ObjectId(userId),
            type: 'add',
          },
        },
        {
          $lookup: {
            from: 'conversion',
            localField: 'conversion_id',
            foreignField: 'conversion_id',
            as: 'conversion',
          },
        },
        {
          $unwind: {
            path: '$conversion',
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $match: {
            $or: [
              {
                'conversion.datetime_conversion': {
                  $gte: new Date(item.start),
                  $lte: new Date(item.end),
                },
              },
              {
                conversion: { $eq: null },
                createdAt: {
                  $gte: new Date(item.start),
                  $lte: new Date(item.end),
                },
              },
            ],
          },
        },
        {
          $group: {
            _id: null,
            totalPoints: { $sum: '$point' },
            list_of_point: {
              $push: {
                point: '$point',
                conversion_id: '$conversion_id',
                action: '$action',
                createdAt: '$createdAt',
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            totalPoints: 1,
            list_of_point: 1,
          },
        },
      ]);

      return {
        ...item,
        sumPoint: point.length > 0 ? point[0].totalPoints : 0,
        list_of_point: point.length > 0 ? point[0].list_of_point : [],
      };
    });
    const point = await Promise.all(data);

    // if (!point || point.length === 0) {
    //   throw new HttpException('No point found', 404);
    // }
    return {
      point,
    };
  }

  async getSpacialPointNextRound(
    startDate: string,
    endDate: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    // Worldwide ranks first. Country tokens only drop out-of-scope PII —
    // they must not re-rank. Minting cron omits access and stays HQ.
    const leaderboard = await this.getQuestRankListOfPoint(startDate, endDate);
    const allowedUserIds = await this.userIdsInMarketScope(
      leaderboard.map((row) => String(row.user_id ?? row._id ?? '')),
      access,
    );

    const result = leaderboard.map((user, index) => {
      const rank = index + 1;
      let specialPoint = 0;
      const breakdown = {
        rank_bonus: 0,
        social_bonus: 0,
        spend_bonus: 0,
      };

      // 1. ถ้าอยู่อันดับ 1-10 ได้ 80 point
      if (rank <= 10) {
        breakdown.rank_bonus = 80;
        specialPoint += 80;
      }

      // 2. ถ้ามี action reward_quest_social ได้ 80 point
      if (user.point_social_reward && user.point_social_reward > 0) {
        breakdown.social_bonus = 80;
        specialPoint += 80;
      }

      // 3. ถ้าใช้จ่ายเกิน 300 ได้ 30 point
      if (user.point >= 300) {
        breakdown.spend_bonus = 30;
        specialPoint += 30;
      }

      return {
        user_id: user.user_id,
        username: user.username,
        email: user.email,
        rank,
        current_point: user.point,
        special_point_next_round: specialPoint,
        breakdown,
      };
    });

    // กรองเฉพาะคนที่ได้ special point
    return result.filter((item) => {
      if (item.special_point_next_round <= 0) return false;
      return (
        allowedUserIds === null || allowedUserIds.has(String(item.user_id))
      );
    });
  }

  /** HQ → null (no filter). Country → in-scope user ids. Missing market is fail-closed. */
  private async userIdsInMarketScope(
    userIds: readonly string[],
    access: AdminGeoAccess,
  ): Promise<Set<string> | null> {
    if (isHqCountrySet(access.countrySet)) return null;
    const objectIds = [
      ...new Set(userIds.filter((id) => Types.ObjectId.isValid(id))),
    ].map((id) => new Types.ObjectId(id));
    if (objectIds.length === 0) return new Set();
    const users = await this.userModel
      .find(mergeMarketScope({ _id: { $in: objectIds } }, access.countrySet))
      .select('_id')
      .lean();
    return new Set(users.map((user) => String(user._id)));
  }
}
