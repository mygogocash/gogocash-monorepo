import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import type {
  AdminV2MembershipSummary,
  AdminV2SummaryResponse,
} from '@gogocash/contracts';

import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireObjectId,
  requireOneOf,
} from 'src/common/mongo-query';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { isGoGoPassBillingLedgerEnabled } from 'src/customer-billing/gogopass-billing-ledger.service';
import {
  gogopassIndexMatches,
  type GoGoPassIndexInfo,
} from 'src/customer-billing/gogopass-index.contract';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { User } from 'src/user/schemas/user.schema';
import { bangkokRewardPeriods } from '../rewards/rewards-summary';
import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  noSummaryPart,
} from '../summary/admin-v2-summary';
import { Membership } from './schemas/membership.schema';

/** The list's own query (`MembershipQueryDto`); `page` and `limit` are ignored. */
export type MembershipSummaryQuery = {
  search?: string;
  tierId?: string;
  status?: string;
  autoRenew?: 'true' | 'false';
};

type Filter = Record<string, any>;
type MonthBounds = { monthStart: Date; nextMonthStart: Date };

/**
 * The list's filters (`MembershipService.getMembers`), checked in its order:
 * `status` (refused unless active, cancelled or expired), `autoRenew` (an
 * admin-granted row has no renewal of its own, so it counts as not
 * renewing) and `tierId`. `status` comes back apart: the left frame sets its
 * own.
 */
function membershipListFilters(query: MembershipSummaryQuery): {
  status: Filter;
  rest: Filter;
} {
  const status: Filter = {};
  if (query.status) {
    status.status = requireOneOf(
      query.status,
      ['active', 'cancelled', 'expired'] as const,
      'status',
    );
  }
  const rest: Filter = {};
  if (query.autoRenew === 'true') {
    rest.will_renew = true;
  } else if (query.autoRenew === 'false') {
    rest.will_renew = mongoose.trusted({ $ne: true });
  }
  if (query.tierId) {
    rest.tier_id = requireObjectId(query.tierId, 'tier id');
  }
  return { status, rest };
}

/**
 * #4361 slice 8, owner question Q4 (option A, decided on 1 Nov 2026): the
 * memberships that ended in the month and have not come back. A member has
 * one row (unique `user_id`) and a return rewrites it to `active`, so a
 * stored `expired` or `cancelled` status means the member is still gone.
 * - `expired`, dated by `end_date`: the GoGoPass sync's expiry (the time ran
 *   out, a free trial that was not continued included) and an account
 *   deletion, which caps `end_date` at the deletion time
 *   (`GoGoPassAccountLifecycleService`). `benefits_terminated_at` and
 *   `provider_status` are not read: a member who left last month and then
 *   deleted the account left last month.
 * - `cancelled`, dated by `cancelled_at`: an admin cancel, which leaves
 *   `end_date` as it was.
 * Option B or C (auto-renew turned off; paying members only) reads the
 * billing record instead and replaces this filter.
 */
function membershipLeftFilter({
  monthStart,
  nextMonthStart,
}: MonthBounds): Filter {
  return {
    $or: [
      {
        status: 'expired',
        end_date: mongoose.trusted({ $gte: monthStart, $lt: nextMonthStart }),
      },
      {
        status: 'cancelled',
        cancelled_at: mongoose.trusted({
          $gte: monthStart,
          $lt: nextMonthStart,
        }),
      },
    ],
  };
}

/**
 * The billing ledger rows (#4069) that are a charge in the month: a first
 * payment or a renewal, above 0 (a free-trial start is an `initial` row at
 * 0), in production, dated by `purchased_at`, else `observed_at`.
 */
function membershipChargeMatch({
  monthStart,
  nextMonthStart,
}: MonthBounds): Filter {
  return {
    event_type: mongoose.trusted({ $in: ['initial', 'renewal'] }),
    price_minor: mongoose.trusted({ $gt: 0 }),
    environment: 'production',
    $or: [
      {
        purchased_at: mongoose.trusted({
          $gte: monthStart,
          $lt: nextMonthStart,
        }),
      },
      {
        purchased_at: null,
        observed_at: mongoose.trusted({
          $gte: monthStart,
          $lt: nextMonthStart,
        }),
      },
    ],
  };
}

function membershipSummaryBlock(
  left: number,
  paid: number | null,
  now: Date,
): AdminV2SummaryResponse<AdminV2MembershipSummary> {
  return adminV2SummaryBlock(
    {
      counts: { left_this_month: left, paid_this_month: paid },
      totals: noSummaryPart(),
      items: noSummaryPart(),
    },
    now,
  );
}

@Injectable()
export class MembershipSummaryService {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
  ) {}

  /**
   * #4361 (BE-02, page 26): `GET /admin/membership/users/summary`, the
   * Membership page's two frames for this Bangkok calendar month, the month
   * `now` falls in. Each takes the list's query and member scope as
   * `MembershipService.getMembers` applies them (search, tierId and
   * autoRenew; paging ignored); `left_this_month` drops `status`, which its
   * frame sets, and `paid_this_month` keeps it. An empty country assignment
   * counts nothing, as the list lists nothing. `paid_this_month` is null
   * while the billing record is not recording, never 0. The member,
   * membership and ledger reads are bounded at 5 s, and the index list read
   * for the recording check is a metadata command without that bound; a
   * timeout fails the call and never answers zeros.
   */
  async summary(
    query: MembershipSummaryQuery,
    access: AdminGeoAccess,
    now: Date,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<AdminV2SummaryResponse<AdminV2MembershipSummary>> {
    const month = bangkokRewardPeriods(now);
    const recording = await this.ledgerRecording(env);
    if (isEmptyCountryAssignment(access.countrySet)) {
      return membershipSummaryBlock(0, recording ? 0 : null, now);
    }
    const { status, rest } = membershipListFilters(query);
    const memberIds = await this.scopedMemberIds(query.search, access);
    const scoped = memberIds
      ? { ...rest, user_id: mongoose.trusted({ $in: memberIds }) }
      : rest;
    const [left, paid] = await Promise.all([
      this.leftThisMonth(scoped, month),
      recording ? this.paidThisMonth({ ...status, ...scoped }, month) : null,
    ]);
    return membershipSummaryBlock(left, paid, now);
  }

  /**
   * Whether the billing record (#4069) is recording: its switch is exactly
   * `1` (`isGoGoPassBillingLedgerEnabled`, the member billing read's
   * `recording`), and every index its writer needs is built, as the writer
   * checks before each write (it records nothing until
   * `migrate:gogopass-billing-ledger` has run). A missing collection reads as
   * not built; any other failure fails the call.
   */
  private async ledgerRecording(env: NodeJS.ProcessEnv): Promise<boolean> {
    if (!isGoGoPassBillingLedgerEnabled(env)) return false;
    let indexes: GoGoPassIndexInfo[];
    try {
      indexes =
        (await this.ledgerModel.collection.indexes()) as GoGoPassIndexInfo[];
    } catch (error) {
      const mongoError = error as { code?: unknown; codeName?: unknown };
      if (
        mongoError?.code === 26 ||
        mongoError?.codeName === 'NamespaceNotFound'
      ) {
        return false;
      }
      throw error;
    }
    return GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.every((required) =>
      indexes.some((index) => gogopassIndexMatches(index, required)),
    );
  }

  /**
   * The list's member scope: when the list searches, or the admin is not
   * head office, it keeps the members whose account matches the search
   * (email or username, any case) in the admin's markets (`mergeMarketScope`:
   * Thailand also matches an account with no market). Null when the list
   * adds no member clause.
   */
  private async scopedMemberIds(
    search: string | undefined,
    access: AdminGeoAccess,
  ): Promise<Types.ObjectId[] | null> {
    if (!search && isHqCountrySet(access.countrySet)) return null;
    const userMatch: Record<string, unknown> = {};
    if (search) {
      const searchRegex = mongoCaseInsensitiveRegex(search);
      userMatch.$or = [{ email: searchRegex }, { username: searchRegex }];
    }
    const users = (await this.userModel
      .find(mongoFilter(mergeMarketScope(userMatch, access.countrySet)))
      .select('_id')
      .lean()
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec()) as Array<{ _id?: unknown }>;
    return users.map((user) => new Types.ObjectId(String(user._id)));
  }

  /** The left frame: `membershipLeftFilter` among the list's members. */
  private leftThisMonth(members: Filter, month: MonthBounds): Promise<number> {
    const leftMembers: Filter = {
      $and: [members, membershipLeftFilter(month)],
    };
    return this.membershipModel
      .countDocuments(mongoFilter(leftMembers))
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }

  /**
   * #4361 slice 8, owner question Q3 (option A, decided on 1 Nov 2026): the
   * GoGoPass members charged in the month (`membershipChargeMatch`), among
   * the list's members (its `status` included). Each member counts once: the
   * count is of member rows. A charge with no member link (unlinked by an
   * erasure, or written while the account was pending deletion), or whose
   * member has no row the list holds, counts for nobody. A charge refunded
   * later still counts: the refund is its own row. Called only while the
   * record is recording. Option B (the THB collected, other currencies
   * apart) or C ("Not available") changes this function and the contract's
   * `paid_this_month`.
   */
  private async paidThisMonth(
    members: Filter,
    month: MonthBounds,
  ): Promise<number> {
    const charged = await this.ledgerModel
      .aggregate<{ _id?: unknown }>(
        [
          { $match: membershipChargeMatch(month) },
          { $group: { _id: '$user_id' } },
        ],
        { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
      )
      .exec();
    const chargedIds = charged.flatMap((group) =>
      group._id == null ? [] : [group._id],
    );
    if (chargedIds.length === 0) return 0;
    const chargedMembers: Filter = {
      $and: [members, { user_id: mongoose.trusted({ $in: chargedIds }) }],
    };
    return this.membershipModel
      .countDocuments(mongoFilter(chargedMembers))
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }
}
