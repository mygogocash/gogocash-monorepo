/**
 * Drawn fixtures for the GoGoPass page (#4214) tests. They mirror the PR #5079
 * dev mock on a November 2026 clock: four members in the pilot out of 100,
 * three free withdrawals this month (47.90 THB waived) and 38 extra Quest
 * points. User IDs are 24 hex characters, as the live API sends them.
 */
import type {
  AdminV2GoGoPassMember,
  AdminV2GoGoPassMemberResponse,
  AdminV2GoGoPassMembersResponse,
  AdminV2GoGoPassSummaryResponse,
} from "@gogocash/contracts";

export const FIXTURE_GOGOPASS_SUMMARY: AdminV2GoGoPassSummaryResponse = {
  entitlementId: "gogopass",
  pilotMembers: 4,
  pilotCap: 100,
  freeWithdrawalsUsed: 3,
  feesWaived: { amount: 47.9, currency: "THB" },
  extraQuestPoints: 38,
  benefits: {
    questBoostPercent: 20,
    freeWithdrawalsPerMonth: 2,
    waiverCap: { amount: 20, currency: "THB" },
  },
  renewalsRecorded: false,
};

/** 1D: no members yet. The benefits and the cap stay. */
export const FIXTURE_GOGOPASS_SUMMARY_EMPTY: AdminV2GoGoPassSummaryResponse = {
  ...FIXTURE_GOGOPASS_SUMMARY,
  pilotMembers: 0,
  freeWithdrawalsUsed: 0,
  feesWaived: { amount: 0, currency: "THB" },
  extraQuestPoints: 0,
};

export const MEMBER_ID_U1 = "68f0aa000000000000000001";
const MEMBER_ID_U2 = "68f0aa000000000000000002";
/** The one member with no username: the cell shows the ID alone (D3). */
export const MEMBER_ID_U4 = "68f0aa000000000000000004";
export const MEMBER_ID_U7 = "68f0aa000000000000000007";
const MEMBER_ID_U8 = "68f0aa000000000000000008";

/** Five rows in API order: newest joined first. */
export const FIXTURE_GOGOPASS_MEMBERS: AdminV2GoGoPassMember[] = [
  {
    userId: MEMBER_ID_U7,
    memberName: { displayName: "mali_srisuk_7", source: "username" },
    joinedAt: "2026-08-01T00:00:00.000Z",
    store: "play_store",
    status: "grace_period",
    freeWithdrawalsUsed: 0,
  },
  {
    userId: MEMBER_ID_U4,
    memberName: { displayName: null, source: null },
    joinedAt: "2026-06-01T00:00:00.000Z",
    store: "app_store",
    status: "billing_issue",
    freeWithdrawalsUsed: 0,
  },
  {
    userId: MEMBER_ID_U2,
    memberName: { displayName: "niran_chai_2", source: "username" },
    joinedAt: "2026-03-01T00:00:00.000Z",
    store: "play_store",
    status: "cancelled",
    freeWithdrawalsUsed: 2,
  },
  {
    userId: MEMBER_ID_U1,
    memberName: { displayName: "somchai_dee_1", source: "username" },
    joinedAt: "2026-01-15T00:00:00.000Z",
    store: "app_store",
    status: "active",
    freeWithdrawalsUsed: 1,
  },
  {
    userId: MEMBER_ID_U8,
    memberName: { displayName: "ploy_wong_8", source: "username" },
    joinedAt: "2025-12-01T00:00:00.000Z",
    store: "app_store",
    status: "expired",
    freeWithdrawalsUsed: 0,
  },
];

export function membersPage(
  rows: AdminV2GoGoPassMember[] = FIXTURE_GOGOPASS_MEMBERS,
  meta: Partial<AdminV2GoGoPassMembersResponse["meta"]> = {},
): AdminV2GoGoPassMembersResponse {
  const total = meta.total ?? rows.length;
  const limit = meta.limit ?? 20;
  return {
    data: rows,
    meta: {
      total,
      page: meta.page ?? 1,
      limit,
      totalPages: meta.totalPages ?? Math.ceil(total / limit),
    },
  };
}

/** 1B: u1 opened. One free withdrawal, 15.50 THB waived, 30 extra points. */
export const FIXTURE_GOGOPASS_MEMBER_U1: AdminV2GoGoPassMemberResponse = {
  userId: MEMBER_ID_U1,
  memberName: { displayName: "somchai_dee_1", source: "username" },
  joinedAt: "2026-01-15T00:00:00.000Z",
  store: "app_store",
  status: "active",
  freeWithdrawalsUsed: 1,
  renewsAt: null,
  renewalsRecorded: false,
  feesWaived: { amount: 15.5, currency: "THB" },
  extraQuestPoints: 30,
};

/** The API's 403 words (`apps/api/src/admin/roles.guard.ts`). */
export const SERVER_FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

/** What the axios interceptor rejects with: the response, `status` on top. */
export function apiFailure(status: number, message: string | string[]) {
  return { status, data: { statusCode: status, message } };
}
