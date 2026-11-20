import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  ADMIN_V2_GOGOPASS_DEFAULT_LIMIT,
  ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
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

import { isGoGoPassBillingLedgerEnabled } from 'src/customer-billing/gogopass-billing-ledger.service';
import {
  resolveGoGoPassBenefitEnvironment,
  resolveGoGoPassBenefitMonth,
} from 'src/customer-billing/gogopass-benefits';
import { UserReadPort } from 'src/user/user-read.port';
import {
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  AdminGoGoPassPort,
  MEMBER_ID_TEXT,
  type GoGoPassBenefitPeriod,
  type GoGoPassMembershipRow,
} from './admin-gogopass.port';

/** One membership as the reads project it, with its joined user. */
type MemberRow = GoGoPassMembershipRow & { user?: { username?: unknown } };

/** Waivers of one benefit month: how many, and the fees they took off in satang. */
type WaiverTally = { count: number; satang: number };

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
 * Country scope applies to the joined user's `market` (the port's market rule)
 * for the summary and the list, and `assertInScope` for one member before the
 * membership is read. An admin with no country assigned reads nothing.
 * Nothing here writes, and no read returns an email, a phone number or a
 * provider id.
 *
 * #6402 Part 9b: every read goes through `AdminGoGoPassPort`
 * (`admin-gogopass.port.ts`); the queries themselves, unchanged, are in
 * `MongoAdminGoGoPassAdapter`. Access checks and every number the routes
 * answer are worked out here.
 */
@Injectable()
export class AdminGoGoPassService {
  constructor(
    private readonly store: AdminGoGoPassPort,
    private readonly users: UserReadPort,
  ) {}

  /** `GET /admin/gogopass`: the three frames and the fixed benefits. */
  async summary(
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<AdminV2GoGoPassSummaryResponse> {
    const rows = isEmptyCountryAssignment(access.countrySet)
      ? []
      : await this.store.listMembers(
          access.countrySet,
          resolveGoGoPassBenefitEnvironment(env),
        );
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
    const { rows, total } = await this.store.pageMembers({
      countrySet: access.countrySet,
      environment: resolveGoGoPassBenefitEnvironment(env),
      status: query.status,
      search,
      page,
      limit,
    });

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
    if (typeof userId !== 'string' || !MEMBER_ID_TEXT.test(userId)) {
      throw new BadRequestException({ message: 'User not found' });
    }
    // The id's text in lower case: what `new ObjectId(id).toHexString()` gave.
    const memberId = userId.toLowerCase();
    const user = await this.users.findGoGoPassMemberById(memberId);
    if (
      !user ||
      (user.anonymized_at !== undefined && user.anonymized_at !== null)
    ) {
      // 404, not 401: the admin client treats a 401 as an expired session.
      throw new NotFoundException({ message: 'User not found' });
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const membership = await this.store.findMembership(
      memberId,
      resolveGoGoPassBenefitEnvironment(env),
    );
    if (!membership) {
      throw new NotFoundException({
        message: ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
      });
    }
    const row: MemberRow = {
      ...membership,
      user_id: memberId,
      user: { username: user.username },
    };

    const [waivers, points] = await Promise.all([
      this.waiversThisMonth(this.inPilot(row, now) ? [row] : [], now),
      this.netPoints([memberId]),
    ]);
    const tally = waivers.get(memberId) ?? { count: 0, satang: 0 };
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
      extraQuestPoints: points.get(memberId) ?? 0,
    };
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
   * has a month (the port sends no read for an empty list).
   */
  private async waiversThisMonth(
    members: readonly MemberRow[],
    now: Date,
  ): Promise<Map<string, WaiverTally>> {
    const tallies = new Map<string, WaiverTally>();
    const periods: GoGoPassBenefitPeriod[] = [];
    for (const member of members) {
      const periodStart = this.benefitMonthStart(member, now);
      if (!periodStart) continue;
      periods.push({ user_id: member.user_id, period_start: periodStart });
    }

    const rows = await this.store.waiverRedemptions(periods);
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
   * for no members (the port sends no read for an empty list).
   */
  private async netPoints(
    userIds: readonly string[],
  ): Promise<Map<string, number>> {
    const net = new Map<string, number>();
    const rows = await this.store.bonusPoints(userIds);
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
