import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types, type PipelineStage } from 'mongoose';

import {
  ADMIN_V2_GOGOPASS_BENEFIT_KEY,
  ADMIN_V2_GOGOPASS_BONUS_ACTION,
  ADMIN_V2_GOGOPASS_DEFAULT_LIMIT,
  ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
  ADMIN_V2_GOGOPASS_MEMBER_STATUSES,
  ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
  ADMIN_V2_GOGOPASS_PILOT_CAP,
  ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT,
  ADMIN_V2_GOGOPASS_STORES,
  ADMIN_V2_GOGOPASS_WAIVER_CAP_THB,
  ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
  adminV2GoGoPassNetPoints,
  adminV2MemberName,
  cutMoneyToMinor,
  type AdminV2GoGoPassMember,
  type AdminV2GoGoPassMemberResponse,
  type AdminV2GoGoPassMemberStatus,
  type AdminV2GoGoPassMembersQuery,
  type AdminV2GoGoPassMembersResponse,
  type AdminV2GoGoPassMoney,
  type AdminV2GoGoPassStore,
  type AdminV2GoGoPassSummaryResponse,
} from '@gogocash/contracts';

import { mongoCaseInsensitiveRegex } from 'src/common/mongo-query';
import { isGoGoPassBillingLedgerEnabled } from 'src/customer-billing/gogopass-billing-ledger.service';
import {
  resolveGoGoPassBenefitEnvironment,
  resolveGoGoPassBenefitMonth,
} from 'src/customer-billing/gogopass-benefits';
import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { Membership } from '../membership/schemas/membership.schema';
import {
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

/** Each read stops after this long instead of scanning on. */
const GOGOPASS_READ_MAX_TIME_MS = 5_000;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** The waiver slots a benefit month has (`GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH`). */
const WAIVER_SLOTS = Array.from(
  { length: ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH },
  (_, index) => index + 1,
);

/** One membership as the reads project it, with its joined user. */
type MemberRow = {
  user_id: Types.ObjectId;
  provider_status?: string;
  provider_store?: unknown;
  start_date?: unknown;
  end_date?: unknown;
  original_purchase_at?: unknown;
  will_renew?: unknown;
  user?: { username?: unknown };
};

type WaiverRow = { user_id: unknown; discount_amount?: unknown };

/** Waivers of one benefit month: how many, and the fees they took off in satang. */
type WaiverTally = { count: number; satang: number };

const MEMBER_FIELDS = {
  _id: 0,
  user_id: 1,
  provider_status: 1,
  provider_store: 1,
  start_date: 1,
  end_date: 1,
  original_purchase_at: 1,
  will_renew: 1,
  'user.username': 1,
} as const;

function validDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

function thb(satang: number): AdminV2GoGoPassMoney {
  return { amount: satang / 100, currency: 'THB' };
}

function storeOf(value: unknown): AdminV2GoGoPassStore {
  const store = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (ADMIN_V2_GOGOPASS_STORES as readonly string[]).includes(store)
    ? (store as AdminV2GoGoPassStore)
    : 'unknown';
}

function isoOf(value: unknown): string {
  return new Date(value as Date).toISOString();
}

/**
 * #4209 (BE-10): the GoGoPass admin reads for page 28 (#4214), typed in
 * `packages/contracts/src/admin-v2-members-quest.ts`. Read only.
 *
 * Who is listed: a RevenueCat membership for the `gogopass` entitlement in the
 * environment whose benefits are honoured here
 * (`resolveGoGoPassBenefitEnvironment`), with one of the contract's statuses,
 * whose account is not erased. The pilot is that set with a status other
 * than expired and an `end_date` still ahead.
 *
 * A waiver counts as this month's when it is a `withdraw_fee_waiver_v1` row
 * in slot 1 or 2 whose `period_start` is the start of the member's benefit
 * month at the read (`resolveGoGoPassBenefitMonth`, anchored on
 * `original_purchase_at`, else `start_date`), and the member is in the pilot.
 * That is the match the withdrawal fee waiver itself uses. Fees are added in
 * whole satang. Extra Quest points are each member's
 * `quest_task_v2_gogopass_bonus` rows, added minus taken back, never negative,
 * expired members included.
 *
 * Country scope applies to the joined user's `market` (`mergeMarketScope`) for
 * the summary and the list, and `assertInScope` for one member before the
 * membership is read. An admin with no country assigned reads nothing.
 * Nothing here writes, and no read returns an email, a phone number or a
 * provider id.
 */
@Injectable()
export class AdminGoGoPassService {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private readonly redemptionModel: Model<GoGoPassBenefitRedemption>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
  ) {}

  /** `GET /admin/gogopass`: the three frames and the fixed benefits. */
  async summary(
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<AdminV2GoGoPassSummaryResponse> {
    const rows = isEmptyCountryAssignment(access.countrySet)
      ? []
      : ((await this.membershipModel
          .aggregate(
            [...this.memberStages(access, env), { $project: MEMBER_FIELDS }],
            { maxTimeMS: GOGOPASS_READ_MAX_TIME_MS },
          )
          .exec()) as MemberRow[]);
    const pilot = rows.filter((row) => this.inPilot(row, now));
    const [waivers, points] = await Promise.all([
      this.waiversThisMonth(pilot, now),
      this.netPoints(rows.map((row) => row.user_id)),
    ]);

    let waiverCount = 0;
    let satang = 0;
    for (const tally of waivers.values()) {
      waiverCount += tally.count;
      satang += tally.satang;
    }
    let extraQuestPoints = 0;
    for (const net of points.values()) extraQuestPoints += net;

    return {
      entitlementId: ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
      pilotMembers: pilot.length,
      pilotCap: ADMIN_V2_GOGOPASS_PILOT_CAP,
      freeWithdrawalsUsed: waiverCount,
      feesWaived: thb(satang),
      extraQuestPoints,
      benefits: {
        questBoostPercent: ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT,
        freeWithdrawalsPerMonth: ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
        waiverCap: {
          amount: ADMIN_V2_GOGOPASS_WAIVER_CAP_THB,
          currency: 'THB',
        },
      },
      renewalsRecorded: isGoGoPassBillingLedgerEnabled(env),
    };
  }

  /**
   * `GET /admin/gogopass/members`: newest `start_date` first, then user id.
   * The query was checked by the DTO; `q` arrives trimmed.
   */
  async members(
    query: AdminV2GoGoPassMembersQuery,
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<AdminV2GoGoPassMembersResponse> {
    const page = query.page ?? 1;
    const limit = query.limit ?? ADMIN_V2_GOGOPASS_DEFAULT_LIMIT;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const search = query.q?.trim() ?? '';
    const stages = this.memberStages(access, env, query.status);
    if (search) {
      const matchers: Record<string, unknown>[] = [
        { 'user.username': mongoCaseInsensitiveRegex(search) },
      ];
      if (OBJECT_ID_HEX.test(search)) {
        matchers.push({ user_id: new Types.ObjectId(search.toLowerCase()) });
      }
      stages.push({ $match: { $or: matchers } });
    }
    stages.push(
      { $sort: { start_date: -1, user_id: 1 } },
      {
        $facet: {
          data: [
            { $skip: (page - 1) * limit },
            { $limit: limit },
            { $project: MEMBER_FIELDS },
          ],
          total: [{ $count: 'count' }],
        },
      },
    );
    const [result] = (await this.membershipModel
      .aggregate(stages, { maxTimeMS: GOGOPASS_READ_MAX_TIME_MS })
      .exec()) as Array<{ data?: MemberRow[]; total?: { count?: number }[] }>;
    const rows = result?.data ?? [];
    const total = result?.total?.[0]?.count ?? 0;

    const waivers = await this.waiversThisMonth(
      rows.filter((row) => this.inPilot(row, now)),
      now,
    );
    return {
      data: rows.map((row) =>
        this.toMember(row, waivers.get(String(row.user_id))?.count ?? 0),
      ),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * `GET /admin/gogopass/members/:userId`. The member page's lookup words: not
   * 24 hex characters is 400 "User not found", an unknown or erased member is
   * 404 "User not found", and a member outside the admin's markets is 403
   * before the membership is read. A member with no GoGoPass row is 404
   * `ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE`.
   */
  async member(
    userId: string,
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<AdminV2GoGoPassMemberResponse> {
    if (typeof userId !== 'string' || !OBJECT_ID_HEX.test(userId)) {
      throw new BadRequestException({ message: 'User not found' });
    }
    const objectId = new Types.ObjectId(userId.toLowerCase());
    const user = (await this.userModel
      .findById(objectId)
      .select('_id username market anonymized_at')
      .lean()
      .maxTimeMS(GOGOPASS_READ_MAX_TIME_MS)
      .exec()) as {
      _id: unknown;
      username?: unknown;
      market?: unknown;
      anonymized_at?: unknown;
    } | null;
    if (
      !user ||
      (user.anonymized_at !== undefined && user.anonymized_at !== null)
    ) {
      // 404, not 401: the admin client treats a 401 as an expired session.
      throw new NotFoundException({ message: 'User not found' });
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const membership = (await this.membershipModel
      .findOne({ user_id: objectId, ...this.memberSetFilter(env) })
      .select(
        'user_id provider_status provider_store start_date end_date original_purchase_at will_renew',
      )
      .lean()
      .maxTimeMS(GOGOPASS_READ_MAX_TIME_MS)
      .exec()) as MemberRow | null;
    if (!membership) {
      throw new NotFoundException({
        message: ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
      });
    }
    const row: MemberRow = {
      ...membership,
      user_id: objectId,
      user: { username: user.username },
    };

    const [waivers, points] = await Promise.all([
      this.waiversThisMonth(this.inPilot(row, now) ? [row] : [], now),
      this.netPoints([objectId]),
    ]);
    const tally = waivers.get(String(objectId)) ?? { count: 0, satang: 0 };
    const recorded = isGoGoPassBillingLedgerEnabled(env);
    const endDate = validDate(row.end_date);
    return {
      ...this.toMember(row, tally.count),
      renewsAt:
        recorded && row.will_renew === true && endDate
          ? endDate.toISOString()
          : null,
      renewalsRecorded: recorded,
      feesWaived: thb(tally.satang),
      extraQuestPoints: points.get(String(objectId)) ?? 0,
    };
  }

  /** The membership filter that defines who is a GoGoPass member here. */
  private memberSetFilter(env: NodeJS.ProcessEnv): Record<string, unknown> {
    return {
      source: 'revenuecat',
      provider_entitlement_id: ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
      provider_environment: resolveGoGoPassBenefitEnvironment(env),
      provider_status: mongoose.trusted({
        $in: [...ADMIN_V2_GOGOPASS_MEMBER_STATUSES],
      }),
    };
  }

  /**
   * The member set joined to its users: erased accounts and members outside
   * the admin's markets drop out at the join (the `$unwind` removes a
   * membership whose user did not match).
   */
  private memberStages(
    access: AdminGeoAccess,
    env: NodeJS.ProcessEnv,
    status?: AdminV2GoGoPassMemberStatus,
  ): PipelineStage[] {
    return [
      {
        $match: {
          ...this.memberSetFilter(env),
          ...(status ? { provider_status: status } : {}),
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          pipeline: [
            {
              $match: mergeMarketScope(
                { anonymized_at: null },
                access.countrySet,
              ),
            },
            { $project: { username: 1 } },
          ],
          as: 'user',
        },
      },
      { $unwind: '$user' },
    ];
  }

  private inPilot(row: MemberRow, now: Date): boolean {
    const endDate = validDate(row.end_date);
    return (
      row.provider_status !== 'expired' &&
      endDate !== null &&
      endDate.getTime() > now.getTime()
    );
  }

  /** The start of the member's benefit month at `now`, or null when it has none yet. */
  private benefitMonthStart(row: MemberRow, now: Date): Date | null {
    const anchor =
      validDate(row.original_purchase_at) ?? validDate(row.start_date);
    if (!anchor) return null;
    try {
      return resolveGoGoPassBenefitMonth(anchor, now).startsAt;
    } catch {
      // The anchor is after `now`: no month has started, so nothing is used.
      return null;
    }
  }

  /**
   * This benefit month's waivers per member (keyed by user id), for members
   * already known to be in the pilot. One read, on the
   * `gogopass_monthly_benefit_usage` index; nothing is read when no member
   * has a month.
   */
  private async waiversThisMonth(
    members: readonly MemberRow[],
    now: Date,
  ): Promise<Map<string, WaiverTally>> {
    const tallies = new Map<string, WaiverTally>();
    const clauses: Record<string, unknown>[] = [];
    for (const member of members) {
      const periodStart = this.benefitMonthStart(member, now);
      if (!periodStart) continue;
      clauses.push({
        user_id: member.user_id,
        benefit_key: ADMIN_V2_GOGOPASS_BENEFIT_KEY,
        period_start: periodStart,
      });
    }
    if (clauses.length === 0) return tallies;

    const rows = (await this.redemptionModel
      .find({ $or: clauses, slot: mongoose.trusted({ $in: WAIVER_SLOTS }) })
      .select('user_id discount_amount')
      .lean()
      .maxTimeMS(GOGOPASS_READ_MAX_TIME_MS)
      .exec()) as WaiverRow[];
    for (const row of rows) {
      const key = String(row.user_id);
      const tally = tallies.get(key) ?? { count: 0, satang: 0 };
      tally.count += 1;
      tally.satang += cutMoneyToMinor(Number(row.discount_amount));
      tallies.set(key, tally);
    }
    return tallies;
  }

  /**
   * Each member's net GoGoPass Quest bonus (keyed by user id), never
   * negative. One read on the `point_user_type_v1` index; nothing is read
   * for no members.
   */
  private async netPoints(
    userIds: readonly Types.ObjectId[],
  ): Promise<Map<string, number>> {
    const net = new Map<string, number>();
    if (userIds.length === 0) return net;
    const rows = (await this.pointModel
      .find({
        user_id: mongoose.trusted({ $in: [...userIds] }),
        type: mongoose.trusted({ $in: ['add', 'remove'] }),
        action: ADMIN_V2_GOGOPASS_BONUS_ACTION,
      })
      .select('user_id type point')
      .lean()
      .maxTimeMS(GOGOPASS_READ_MAX_TIME_MS)
      .exec()) as Array<{ user_id: unknown; type?: unknown; point?: unknown }>;
    const byMember = new Map<
      string,
      { type: 'add' | 'remove'; point: number }[]
    >();
    for (const row of rows) {
      const key = String(row.user_id);
      const list = byMember.get(key) ?? [];
      list.push({
        type: row.type === 'remove' ? 'remove' : 'add',
        point: Number(row.point),
      });
      byMember.set(key, list);
    }
    for (const [key, list] of byMember) {
      net.set(key, adminV2GoGoPassNetPoints(list));
    }
    return net;
  }

  private toMember(row: MemberRow, waivers: number): AdminV2GoGoPassMember {
    return {
      userId: String(row.user_id),
      memberName: adminV2MemberName(row.user?.username),
      joinedAt: isoOf(row.start_date),
      store: storeOf(row.provider_store),
      status: row.provider_status as AdminV2GoGoPassMemberStatus,
      freeWithdrawalsUsed: waivers,
    };
  }
}
