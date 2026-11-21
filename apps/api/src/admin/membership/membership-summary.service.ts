import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import type {
  AdminV2MembershipSummary,
  AdminV2SummaryResponse,
} from '@gogocash/contracts';

import { requireObjectId, requireOneOf } from 'src/common/mongo-query';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import { isGoGoPassBillingLedgerEnabled } from 'src/customer-billing/gogopass-billing-ledger.service';
import { gogopassIndexMatches } from 'src/customer-billing/gogopass-index.contract';
import { UserReadPort, type MemberTextSearch } from 'src/user/user-read.port';
import { bangkokRewardPeriods } from '../rewards/rewards-summary';
import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  adminV2SummaryBlock,
  noSummaryPart,
} from '../summary/admin-v2-summary';
import {
  type MembershipSummaryMembers,
  type MembershipSummaryMonth,
  type MembershipSummaryPaidMembers,
  MembershipSummaryPort,
} from './membership-summary.port';

/** The list's own query (`MembershipQueryDto`); `page` and `limit` are ignored. */
export type MembershipSummaryQuery = {
  search?: string;
  tierId?: string;
  status?: string;
  autoRenew?: 'true' | 'false';
};

/**
 * The list's filters (`MembershipService.getMembers`), checked in its order:
 * `status` (refused unless active, cancelled or expired), `autoRenew` (an
 * admin-granted row has no renewal of its own, so it counts as not
 * renewing) and `tierId`. `status` comes back apart: the left frame sets its
 * own.
 */
function membershipListFilters(query: MembershipSummaryQuery): {
  status: { status?: string };
  rest: { renews?: boolean; tierId?: string };
} {
  const status: { status?: string } = {};
  if (query.status) {
    status.status = requireOneOf(
      query.status,
      ['active', 'cancelled', 'expired'] as const,
      'status',
    );
  }
  const rest: { renews?: boolean; tierId?: string } = {};
  if (query.autoRenew === 'true') {
    rest.renews = true;
  } else if (query.autoRenew === 'false') {
    rest.renews = false;
  }
  if (query.tierId) {
    rest.tierId = requireObjectId(query.tierId, 'tier id').toHexString();
  }
  return { status, rest };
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

/**
 * The Membership page's two frames (#4361). Since #6402 Part 21b it reads the
 * memberships and the billing ledger only through `MembershipSummaryPort`, and
 * the members through `UserReadPort`; it injects no model.
 */
@Injectable()
export class MembershipSummaryService {
  constructor(
    private readonly store: MembershipSummaryPort,
    private readonly users: UserReadPort,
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
    const { monthStart, nextMonthStart } = bangkokRewardPeriods(now);
    const month: MembershipSummaryMonth = { monthStart, nextMonthStart };
    const recording = await this.ledgerRecording(env);
    if (isEmptyCountryAssignment(access.countrySet)) {
      return membershipSummaryBlock(0, recording ? 0 : null, now);
    }
    const { status, rest } = membershipListFilters(query);
    const memberIds = await this.scopedMemberIds(query.search, access);
    const scoped: MembershipSummaryMembers = memberIds
      ? { ...rest, memberIds: memberIds.map((id) => id.toHexString()) }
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
   * not built (the port answers `'missing'`); any other failure fails the
   * call.
   */
  private async ledgerRecording(env: NodeJS.ProcessEnv): Promise<boolean> {
    if (!isGoGoPassBillingLedgerEnabled(env)) return false;
    const indexes = await this.store.listLedgerIndexes();
    if (indexes === 'missing') return false;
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
    const text: MemberTextSearch = search
      ? { kind: 'emailOrUsername', text: search }
      : { kind: 'none' };
    const ids = await this.users.listMemberIdsBySearchAndMarket(
      text,
      access.countrySet,
    );
    return ids.map((id) => new Types.ObjectId(String(id)));
  }

  /**
   * The left frame: the list's members whose membership ended in the month
   * and has not come back (`MembershipSummaryPort.countLeftInMonth`).
   */
  private leftThisMonth(
    members: MembershipSummaryMembers,
    month: MembershipSummaryMonth,
  ): Promise<number> {
    return this.store.countLeftInMonth(members, month);
  }

  /**
   * #4361 slice 8, owner question Q3 (option A, decided on 1 Nov 2026): the
   * GoGoPass members charged in the month (`listChargedMemberIds`), among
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
    members: MembershipSummaryPaidMembers,
    month: MembershipSummaryMonth,
  ): Promise<number> {
    const charged = await this.store.listChargedMemberIds(month);
    const chargedIds = charged.flatMap((id) => (id == null ? [] : [id]));
    if (chargedIds.length === 0) return 0;
    return this.store.countChargedMembers(members, chargedIds);
  }
}
