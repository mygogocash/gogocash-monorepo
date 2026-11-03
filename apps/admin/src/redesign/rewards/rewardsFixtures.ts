/**
 * Test data for page 4 (#4373), in the shapes the API sends: the summary of
 * `GET /admin/rewards/summary` (the canvas's October 2026 numbers, as
 * `mockAdminV2Shared.ts` serves them), Given rewards rows and member
 * lookups. Synthetic, low-entropy values only.
 */
import type {
  AdminV2MemberLookupHit,
  AdminV2RewardsSummary,
} from "@gogocash/contracts";

import type { RewardHistoryRow } from "@/lib/api/adminModulesApi";

export const MEMBER_A = "665f0c0ffee00000000000a1";
export const MEMBER_B = "665f0c0ffee00000000000a4";
export const MEMBER_FROZEN = "665f0c0ffee00000000000a2";
export const MEMBER_UNKNOWN = "665f0c0ffee00000000000b9";

function thb(amount: number) {
  return { amount, currency: "THB" };
}

function usd(amount: number) {
  return { amount, currency: "USD" };
}

export const REWARDS_SUMMARY: AdminV2RewardsSummary = {
  counts: {},
  totals: {},
  asOf: "2026-10-15T02:30:00.000Z",
  items: {
    THB: {
      counts: {
        given_this_month: 5,
        given_this_year: 112,
        members_this_month: 5,
        members_this_year: 64,
        prize_this_month: 3,
        giveaway_this_month: 1,
        compensation_this_month: 1,
        untyped_this_month: 0,
        prize_this_year: 66,
        giveaway_this_year: 27,
        compensation_this_year: 19,
        untyped_this_year: 0,
      },
      totals: {
        given_this_month: thb(620),
        given_this_year: thb(14870),
        prize_this_month: thb(550),
        giveaway_this_month: thb(30),
        compensation_this_month: thb(40),
        untyped_this_month: thb(0),
        prize_this_year: thb(10450),
        giveaway_this_year: thb(2960),
        compensation_this_year: thb(1460),
        untyped_this_year: thb(0),
      },
    },
    USD: {
      counts: {
        given_this_month: 0,
        given_this_year: 1,
        members_this_month: 0,
        members_this_year: 1,
        prize_this_month: 0,
        giveaway_this_month: 0,
        compensation_this_month: 0,
        untyped_this_month: 0,
        prize_this_year: 0,
        giveaway_this_year: 0,
        compensation_this_year: 0,
        untyped_this_year: 1,
      },
      totals: {
        given_this_month: usd(0),
        given_this_year: usd(25.5),
        prize_this_month: usd(0),
        giveaway_this_month: usd(0),
        compensation_this_month: usd(0),
        untyped_this_month: usd(0),
        prize_this_year: usd(0),
        giveaway_this_year: usd(0),
        compensation_this_year: usd(0),
        untyped_this_year: usd(25.5),
      },
    },
  },
};

/** One Given rewards row; the time is UTC noon, the same day in every zone. */
export function historyRow(
  overrides: Partial<RewardHistoryRow> = {},
): RewardHistoryRow {
  return {
    given_at: "2026-10-14T12:00:00.000Z",
    user_id: MEMBER_A,
    username: "somchai.k",
    reward_kind: "giveaway",
    amount: 30,
    currency: "THB",
    reason: "LINE OA quiz winner",
    reference: "Campaign LINE-1012",
    given_by: "nok.s",
    source: "wallet_adjustment",
    source_id: "665f0c0ffee0f00000000001",
    ...overrides,
  };
}

/** A member lookup hit (BE-05), found by member ID unless overridden. */
export function lookupHit(
  userId: string,
  username: string,
  overrides: Partial<AdminV2MemberLookupHit> = {},
): AdminV2MemberLookupHit {
  return {
    userId,
    name: { displayName: username, source: "username" },
    status: "active",
    walletFrozen: false,
    walletFrozenAt: null,
    matchedBy: "user_id",
    ...overrides,
  };
}
