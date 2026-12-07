import { BadRequestException, Injectable } from '@nestjs/common';

import {
  ADMIN_V2_REWARD_HISTORY_STATUSES,
  ADMIN_V2_REWARD_STATUS_MESSAGE,
  fromMinorUnits,
  type AdminV2RewardHistorySource,
  type AdminV2RewardHistoryStatus,
  type AdminV2RewardRowStatus,
  type AdminV2RewardScheduleNotGivenCode,
} from '@gogocash/contracts';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  isHqCountrySet,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  optionalGiverId,
  optionalSearchPattern,
  rewardGiversFrom,
  type RewardGiver,
} from './reward-history-filters';
import { isRewardKind, type RewardKind } from './reward-record';
import { RewardsReadPort } from './rewards-read.port';
import {
  bangkokRewardPeriods,
  rewardsSummaryFromFacet,
  type RewardsSummaryResponse,
} from './rewards-summary';

const MAX_PAGE = 10_000;
const MAX_LIMIT = 100;

export type RewardHistoryQuery = {
  page?: string | number;
  limit?: string | number;
  user?: string;
  kind?: string;
  from?: string;
  to?: string;
  /** #4178: the 24-character ID of the admin who gave it. */
  given_by?: string;
  /** #4178: part of a username, member ID, reason or reference. */
  q?: string;
  /** #3504 S2b: the contract's `status`; absent is `given`. */
  status?: unknown;
};

export type RewardHistoryRow = {
  given_at: Date | string | null;
  user_id: string | null;
  username: string | null;
  reward_kind: RewardKind | null;
  amount: number;
  currency: string;
  reason: string | null;
  reference: string | null;
  given_by: string | null;
  source: AdminV2RewardHistorySource;
  source_id: string;
  /** #3504 S2b: `given`, or the later payout's state. */
  status: AdminV2RewardRowStatus;
  /** On a later payout's row, and on a record a later payout paid. */
  scheduled_id?: string;
  pay_at?: string;
  /** On a record a later payout paid: paid more than 5 minutes after pay_at. */
  late?: boolean;
  not_given_code?: AdminV2RewardScheduleNotGivenCode;
  cancelled_at?: string;
  cancelled_by?: string;
  cancel_reason?: string;
};

/**
 * #3483 step 5 — `GET /admin/rewards`, the server-side Rewards history.
 *
 * One aggregation over the three record shapes, so pagination and the total
 * are exact across them:
 *   - `walletadjustments` credits (the reward record, and old "Add extra
 *     cashback" credits whose preset becomes the type);
 *   - `reward_conversion_quest` conversions (old Create Reward grants and
 *     quest rank payouts; quest-linked rows read as Prize).
 * Debits are not rewards. Reads only.
 */
@Injectable()
export class RewardsService {
  constructor(
    private readonly rewardsRead: RewardsReadPort,
    private readonly adminActivity: AdminActivityService,
  ) {}

  /**
   * #4177: `GET /admin/rewards/summary`, the totals above the list. One
   * aggregate, bounded by `maxTimeMS`, over this Bangkok calendar year of the
   * rows `listHistory` reads, in the same country scope (rewards-summary.ts).
   */
  async summary(
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<RewardsSummaryResponse> {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return rewardsSummaryFromFacet(undefined, now);
    }
    const facet = await this.rewardsRead.rewardsSummary(
      bangkokRewardPeriods(now),
      access.countrySet,
    );
    return rewardsSummaryFromFacet(facet, now);
  }

  async listHistory(
    query: RewardHistoryQuery,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const status = historyStatus(query?.status);
    const page = boundedInteger(query?.page, 1, MAX_PAGE, 'page');
    const limit = boundedInteger(query?.limit, 20, MAX_LIMIT, 'limit');
    const kind = optionalKind(query?.kind);
    const userId = optionalMemberId(query?.user);
    const range = optionalRange(query?.from, query?.to);
    const giverId = optionalGiverId(query?.given_by);
    const search = optionalSearchPattern(query?.q);

    if (isEmptyCountryAssignment(access.countrySet)) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }
    if (userId && !isHqCountrySet(access.countrySet)) {
      const member = await this.rewardsRead.findMemberForScope(userId);
      assertInScope(
        marketCodesOf((member ?? {}) as { market?: unknown }),
        access.countrySet,
      );
    }

    const { rows, total } = await this.rewardsRead.rewardHistoryPage({
      status,
      page,
      limit,
      countrySet: access.countrySet,
      memberId: userId,
      kind,
      range,
      giverId,
      search,
    });

    const conversionIds = rows
      .filter((row) => row.source === 'reward_conversion')
      .map((row) => String(row._id));
    const givenBy = conversionIds.length
      ? await this.adminActivity.actorLabelsFor({
          entity_type: 'conversion',
          entity_ids: conversionIds,
          action: 'conversion.reward_granted',
        })
      : new Map<string, string>();

    const data: RewardHistoryRow[] = rows.map((row) => {
      const member = (row.member ?? {}) as { username?: unknown };
      // #3504 S2b: a later payout not (yet) paid is its own row.
      if (row.source === 'scheduled_reward') {
        return scheduledRewardRow(row, member);
      }
      const sourceId = String(row._id);
      return {
        given_at: (row.given_at as Date | string | undefined) ?? null,
        user_id: row.user_id ? String(row.user_id) : null,
        username: textOrNull(member.username),
        reward_kind: isRewardKind(row.reward_kind) ? row.reward_kind : null,
        amount: Number(row.amount ?? 0),
        currency: String(row.currency || 'THB').toUpperCase(),
        reason: textOrNull(row.reason),
        reference: textOrNull(row.reference),
        given_by:
          row.source === 'reward_conversion'
            ? (givenBy.get(sourceId) ?? null)
            : textOrNull(row.given_by),
        source:
          row.source === 'reward_conversion'
            ? 'reward_conversion'
            : 'wallet_adjustment',
        source_id: sourceId,
        status: 'given',
        ...paidLaterFields(row),
      };
    });

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * #4178: `GET /admin/rewards/givers`, the Given by list of `listHistory`:
   * the admins who gave a reward this admin can see, from the same two record
   * shapes in the same geo scope. Old conversions that kept no admin ID are
   * not in it; `given_by` can never match them either.
   */
  async listGivers(
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ data: RewardGiver[] }> {
    if (isEmptyCountryAssignment(access.countrySet)) return { data: [] };
    return {
      data: rewardGiversFrom(
        await this.rewardsRead.rewardGivers(access.countrySet),
      ),
    };
  }
}

function boundedInteger(
  value: string | number | undefined,
  fallback: number,
  maximum: number,
  field: string,
): number {
  if (value === undefined || value === '') return fallback;
  const parsed =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (
    typeof parsed !== 'number' ||
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > maximum
  ) {
    throw new BadRequestException(
      `${field} must be an integer between 1 and ${maximum}`,
    );
  }
  return parsed;
}

function optionalKind(value: unknown): RewardKind | undefined {
  if (value === undefined || value === '') return undefined;
  const kind = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!isRewardKind(kind)) {
    throw new BadRequestException(
      'kind must be giveaway, prize or compensation',
    );
  }
  return kind;
}

function optionalMemberId(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-f0-9]{24}$/i.test(id)) {
    throw new BadRequestException('user must be a 24-character member ID');
  }
  return id;
}

function optionalRange(
  from: unknown,
  to: unknown,
): { from?: Date; to?: Date } | undefined {
  const parse = (value: unknown, field: string) => {
    if (value === undefined || value === '') return undefined;
    const date = new Date(typeof value === 'string' ? value : '');
    if (typeof value !== 'string' || Number.isNaN(date.getTime())) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return date;
  };
  const fromDate = parse(from, 'from');
  const toDate = parse(to, 'to');
  if (fromDate && toDate && fromDate > toDate) {
    throw new BadRequestException('from must be before or equal to to');
  }
  if (!fromDate && !toDate) return undefined;
  return {
    ...(fromDate ? { from: fromDate } : {}),
    ...(toDate ? { to: toDate } : {}),
  };
}

/** Text a row shows: trimmed, or null when blank or not text. */
function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * #3504 S2b: `status`, in the contract's words. Absent is `given` (today's
 * rows); any other value, an empty one included, is 400 with the contract's
 * message, as the admin mock answers.
 */
function historyStatus(value: unknown): AdminV2RewardHistoryStatus {
  if (value === undefined) return 'given';
  const status = ADMIN_V2_REWARD_HISTORY_STATUSES.find(
    (known) => known === value,
  );
  if (status === undefined) {
    throw new BadRequestException(ADMIN_V2_REWARD_STATUS_MESSAGE);
  }
  return status;
}

/** On a record a later payout paid: the payout, its pay_at and late. */
function paidLaterFields(
  row: Record<string, unknown>,
): Pick<RewardHistoryRow, 'scheduled_id' | 'pay_at' | 'late'> {
  if (!row.scheduled_id || !(row.pay_at instanceof Date)) return {};
  return {
    scheduled_id: String(row.scheduled_id),
    pay_at: row.pay_at.toISOString(),
    late: row.late === true,
  };
}

/**
 * #3504 S2b: a later payout not (yet) paid as its list row (the contract's
 * AdminV2RewardHistoryRow): given_at null, given by the admin who scheduled
 * it, the amount from whole minor units, its state and, by state, its
 * not-given code or who cancelled it, when and why. GET /admin/rewards and
 * the cancel's answer both build it here.
 */
export function scheduledRewardRow(
  payout: Record<string, unknown>,
  member: { username?: unknown } | null | undefined,
): RewardHistoryRow {
  const id = String(payout._id);
  const status = payout.status as AdminV2RewardRowStatus;
  const cancelledAt = payout.cancelled_at;
  return {
    given_at: null,
    user_id: payout.user_id ? String(payout.user_id) : null,
    username: textOrNull(member?.username),
    reward_kind: isRewardKind(payout.reward_kind) ? payout.reward_kind : null,
    amount: fromMinorUnits(Number(payout.amount_minor)),
    currency: String(payout.currency || 'THB').toUpperCase(),
    reason: textOrNull(payout.reason),
    reference: textOrNull(payout.reference),
    given_by: textOrNull(payout.admin_name),
    source: 'scheduled_reward',
    source_id: id,
    status,
    scheduled_id: id,
    pay_at: new Date(payout.pay_at as Date).toISOString(),
    ...(typeof payout.not_given_code === 'string'
      ? {
          not_given_code:
            payout.not_given_code as AdminV2RewardScheduleNotGivenCode,
        }
      : {}),
    ...(status === 'cancelled' &&
    cancelledAt instanceof Date &&
    typeof payout.cancelled_by === 'string' &&
    typeof payout.cancel_reason === 'string'
      ? {
          cancelled_at: cancelledAt.toISOString(),
          cancelled_by: payout.cancelled_by,
          cancel_reason: payout.cancel_reason,
        }
      : {}),
  };
}
