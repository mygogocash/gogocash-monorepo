import type { Types } from 'mongoose';

import type {
  ReferralClaimSettleInput,
  ReferralClaimSettlement,
} from 'src/user/referral-claim-settle';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  ReferralFunnelDeadLinkRow,
  ReferralFunnelTallyRow,
} from './referral-funnel';

export type AdminReferralsUserRow = Record<string, unknown> & {
  _id?: { toString(): string };
  email?: string;
  username?: string;
  referred_by?: string;
  referral_code?: string;
  createdAt?: unknown;
};

export type AdminReferralsInsightPeopleRow = {
  friends_joined?: number;
  friends_shopped?: number;
  inviters?: number;
};

export type AdminReferralsPayoutRow = Record<string, unknown> & {
  _id?: { toString(): string };
  voided_at?: unknown;
  createdAt?: unknown;
};

/**
 * Storage boundary for `ReferralsService` (admin referral views, payouts,
 * funnel, claims, and insights). Keeps all Mongoose models out of
 * `ReferralsService`.
 */
export abstract class AdminReferralsPort {
  abstract hasUnpaidDeps(): boolean;

  abstract readUnpaidBonusInputs(): Promise<{
    fee: Record<string, unknown> | null;
    livePercent: number;
    markedDocs: Record<string, unknown>[];
    offerMaxCaps: Awaited<
      ReturnType<
        typeof import('src/withdraw/conversion-offer-identity.util').loadOfferMaxCapIndex
      >
    >;
  }>;

  abstract findUsersWithInviterByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]>;

  abstract findUserUsernamesByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]>;

  abstract hasFunnelDeps(): boolean;

  abstract readFunnelAggregates(input: {
    dayFilter: Record<string, unknown>;
    openedWindow: Record<string, unknown>;
    minOpens: number;
    deadLimit: number;
    deadPercentExpression: Record<string, unknown>;
  }): Promise<{
    tally: ReferralFunnelTallyRow[];
    deadLinks: ReferralFunnelDeadLinkRow[];
    holdingRows: Array<{ visitors?: number; nextDeletion?: Date | null }>;
  }>;

  abstract findFriendsPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ users: AdminReferralsUserRow[]; total: number }>;

  abstract findReferrersInScope(
    referrerIds: readonly string[],
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<AdminReferralsUserRow[]>;

  abstract findCandidateFriendIdsInScope(
    filter: Record<string, unknown>,
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Array<{ _id?: unknown }>>;

  abstract findPayoutsByReferees(
    refereeIds: readonly Types.ObjectId[],
    fields: string,
  ): Promise<Record<string, unknown>[]>;

  abstract findUserById(
    userId: Types.ObjectId,
    select?: string,
  ): Promise<Record<string, unknown> | null>;

  abstract findUserUsernameByIdCatching(
    userId: string,
  ): Promise<Record<string, unknown> | null>;

  abstract findUserUsernameInScopeCatching(
    userId: string,
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Record<string, unknown> | null>;

  abstract hasClaimsDep(): boolean;

  abstract findReferralClaimsPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ rows: Record<string, unknown>[]; total: number }>;

  abstract findClaimPartiesByIds(
    ids: readonly unknown[],
  ): Promise<Record<string, unknown>[]>;

  abstract settleClaim(
    input: ReferralClaimSettleInput,
    warn: (message: string) => void,
  ): Promise<ReferralClaimSettlement>;

  abstract hasVisitDep(): boolean;

  abstract findConvertedVisitsForFriend(
    friendId: Types.ObjectId,
    select?: string,
  ): Promise<Record<string, unknown>[]>;

  abstract isInviteCodeJourneysIndexReady(): Promise<boolean>;

  abstract findInviteCodeJourneyVisits(input: {
    filter: Record<string, unknown>;
    select: string;
    sort: Record<string, 1 | -1>;
    hint: string;
    limit: number;
  }): Promise<Record<string, unknown>[]>;

  abstract findInviterCodeById(
    id: string,
  ): Promise<{ referral_code?: string } | null>;

  abstract findInviterIdByCode(code: string): Promise<{ _id?: unknown } | null>;

  abstract findFriendsByIdsWithMarketScope(
    ids: readonly unknown[],
    marketScope: Record<string, unknown>,
  ): Promise<Array<{ _id?: unknown; createdAt?: unknown }>>;

  abstract findFriendsForSummary(input: {
    inviterIdHex: string;
    market: string;
    countrySet: AdminGeoAccess['countrySet'];
  }): Promise<Array<{ _id?: unknown }>>;

  abstract readInsightsData(input: {
    listMarket: string;
    withinWindow: Record<string, unknown>;
    paidWindow: Record<string, unknown>;
    purchaseStatuses: readonly string[];
  }): Promise<{
    people: AdminReferralsInsightPeopleRow[];
    payouts: Record<string, unknown>[];
  }>;

  abstract findPayoutLedgerPage(input: {
    filter: Record<string, unknown>;
    select: string;
    skip: number;
    limit: number;
  }): Promise<{ rows: AdminReferralsPayoutRow[]; total: number }>;

  abstract findPayoutLedgerAll(input: {
    filter: Record<string, unknown>;
    select: string;
    maxTimeMS: number;
    sortDesc?: boolean;
  }): Promise<AdminReferralsPayoutRow[]>;

  abstract findConversionBonusRowsByKeys(
    keys: readonly string[],
    maxTimeMS?: number,
  ): Promise<Record<string, unknown>[]>;
}

export function isAdminReferralsPort(
  value: unknown,
): value is AdminReferralsPort {
  return (
    value instanceof AdminReferralsPort ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as AdminReferralsPort).findFriendsPage === 'function' &&
      typeof (value as AdminReferralsPort).readUnpaidBonusInputs === 'function')
  );
}
