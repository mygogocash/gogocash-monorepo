import { describe, expect, it, vi } from "vitest";

import type { RewardHistoryRow } from "@/lib/api/adminModulesApi";

import { formatDateTimeLine } from "../format";
import {
  GIVEN_REWARDS_STATUS_OPTIONS,
  cancelProven,
  cancelReasonProblem,
  cancelRefusedAsFinal,
  dateFilterBounds,
  normalizeRewardSearch,
  rewardKindLabel,
  rewardRowStatus,
  rewardRowTime,
  rewardStatusNote,
  rewardStatusTag,
} from "./givenRewardsModel";
import { historyRow } from "./rewardsFixtures";

const SCHEDULED_ID = "665f0c0ffee0e00000000001";

describe("givenRewardsModel", () => {
  it("maps date presets to inclusive from/to instants on local days; this month runs to its last day (2b-2 review, LOW-1)", () => {
    const now = new Date(2026, 9, 27, 15, 30); // 27 Oct 2026, 15:30 local
    expect(dateFilterBounds("", now)).toEqual({});
    expect(dateFilterBounds("7d", now)).toEqual({
      from: new Date(2026, 9, 21, 0, 0, 0, 0).toISOString(),
      to: new Date(2026, 9, 27, 23, 59, 59, 999).toISOString(),
    });
    expect(dateFilterBounds("30d", now)).toEqual({
      from: new Date(2026, 8, 28, 0, 0, 0, 0).toISOString(),
      to: new Date(2026, 9, 27, 23, 59, 59, 999).toISOString(),
    });
    expect(dateFilterBounds("month", now)).toEqual({
      from: new Date(2026, 9, 1, 0, 0, 0, 0).toISOString(),
      to: new Date(2026, 9, 31, 23, 59, 59, 999).toISOString(),
    });
  });

  // #5377 (INFO 3): where the clocks go back at midnight, 23:59:59.999 comes
  // twice and a local date names the first one, an hour before the day ends.
  // The day ends just before the next day starts. Expected instants are the
  // tz database's, written out, not computed the way the code computes them.
  it.each([
    // Saturday 4 April 2026: Santiago goes from -03 to -04 at midnight.
    [
      "America/Santiago",
      "2026-04-04T15:00:00.000Z",
      "2026-04-05T03:59:59.999Z",
    ],
    // Thursday 29 October 2026: Cairo goes from +03 to +02 at midnight.
    ["Africa/Cairo", "2026-10-29T10:00:00.000Z", "2026-10-29T21:59:59.999Z"],
  ])(
    "in %s, the last day of Last 7 and 30 days runs to its true end on the day the clocks go back at midnight",
    (zone, nowIso, endOfDay) => {
      vi.stubEnv("TZ", zone);
      try {
        const now = new Date(nowIso);
        expect(dateFilterBounds("7d", now).to).toBe(endOfDay);
        expect(dateFilterBounds("30d", now).to).toBe(endOfDay);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("trims and caps the search box at 100 characters", () => {
    expect(normalizeRewardSearch("  Shopee #A1  ")).toBe("Shopee #A1");
    expect(normalizeRewardSearch("   ")).toBeUndefined();
    expect(normalizeRewardSearch("x".repeat(120))).toBe("x".repeat(100));
  });

  it("labels reward kinds in sentence case", () => {
    expect(rewardKindLabel("prize")).toBe("Prize");
    expect(rewardKindLabel(null)).toBe("—");
  });

  it("lists the statuses with Given first, today's list, and reads a row without a status as given (#4373 slice 2b)", () => {
    expect(GIVEN_REWARDS_STATUS_OPTIONS.map((option) => option.value)).toEqual([
      "given",
      "scheduled",
      "cancelled",
      "not_given",
      "failed",
      "all",
    ]);
    expect(GIVEN_REWARDS_STATUS_OPTIONS.map((option) => option.label)).toEqual([
      "Given",
      "Scheduled",
      "Cancelled",
      "Not given",
      "Failed",
      "All statuses",
    ]);
    const given = historyRow();
    expect(rewardRowStatus(given)).toBe("given");
    expect(rewardStatusTag(given)).toBeNull();
    expect(rewardStatusNote(given)).toBeNull();
    expect(rewardRowTime(given)).toBe("2026-10-14T12:00:00.000Z");
  });

  it("tags a later payout by its state, uses its pay_at as its time, and says who cancelled it or why it was not paid (#4373 slice 2b)", () => {
    const later = (overrides: Partial<RewardHistoryRow>) =>
      historyRow({
        given_at: null,
        source: "scheduled_reward",
        source_id: SCHEDULED_ID,
        scheduled_id: SCHEDULED_ID,
        pay_at: "2026-11-20T12:00:00.000Z",
        ...overrides,
      });
    expect(rewardStatusTag(later({ status: "scheduled" }))).toBe("Scheduled");
    expect(rewardRowTime(later({ status: "scheduled" }))).toBe(
      "2026-11-20T12:00:00.000Z",
    );
    expect(rewardStatusNote(later({ status: "scheduled" }))).toBeNull();
    expect(rewardStatusTag(later({ status: "cancelled" }))).toBe("Cancelled");
    expect(
      rewardStatusNote(
        later({
          status: "cancelled",
          cancelled_at: "2026-11-05T12:00:00.000Z",
          cancelled_by: "krit.n",
          cancel_reason: "Wrong member",
        }),
      ),
    ).toBe(
      `Cancelled by krit.n on ${formatDateTimeLine("2026-11-05T12:00:00.000Z")}: Wrong member`,
    );
    expect(rewardStatusTag(later({ status: "not_given" }))).toBe("Not given");
    expect(
      rewardStatusNote(
        later({ status: "not_given", not_given_code: "wallet_frozen" }),
      ),
    ).toBe("Not paid at its time: the member's wallet was frozen.");
    // #5376: disabled after it was kept, so it is not paid at its time.
    expect(
      rewardStatusNote(
        later({ status: "not_given", not_given_code: "account_disabled" }),
      ),
    ).toBe(
      "Not paid at its time: the account was disabled, so the member could not sign in.",
    );
    expect(rewardStatusTag(later({ status: "failed" }))).toBe("Failed");
    expect(rewardStatusNote(later({ status: "failed" }))).toBe(
      "Not paid after 5 tries. It does not pay by itself.",
    );
  });

  it("checks a cancel's reason, its proof and a final refusal before the page says anything (#4373 slice 2b)", () => {
    expect(cancelReasonProblem("Wrong member")).toBeNull();
    expect(cancelReasonProblem("x".repeat(200))).toBeNull();
    expect(cancelReasonProblem("x".repeat(201))).toBe(
      "A reason is 1 to 200 characters.",
    );
    expect(cancelReasonProblem("   ")).toBe("A reason is 1 to 200 characters.");
    expect(
      cancelProven(
        { status: "cancelled", scheduled_id: SCHEDULED_ID },
        SCHEDULED_ID,
      ),
    ).toBe(true);
    expect(
      cancelProven(
        { status: "scheduled", scheduled_id: SCHEDULED_ID },
        SCHEDULED_ID,
      ),
    ).toBe(false);
    expect(
      cancelProven(
        { status: "cancelled", scheduled_id: "665f0c0ffee0e00000000002" },
        SCHEDULED_ID,
      ),
    ).toBe(false);
    expect(cancelProven(null, SCHEDULED_ID)).toBe(false);
    expect(
      cancelRefusedAsFinal({
        status: 409,
        data: { code: "REWARD_ALREADY_PAID", message: "Paid." },
      }),
    ).toBe(true);
    expect(
      cancelRefusedAsFinal({
        status: 409,
        data: { code: "REWARD_NOT_SCHEDULED", message: "Final." },
      }),
    ).toBe(true);
    expect(
      cancelRefusedAsFinal({
        status: 409,
        data: { code: "ADMIN_ACTOR_PRECONDITION_FAILED", message: "Actor." },
      }),
    ).toBe(false);
    expect(
      cancelRefusedAsFinal({
        status: 404,
        data: { message: "Scheduled reward not found" },
      }),
    ).toBe(false);
    expect(cancelRefusedAsFinal(new Error("Couldn't reach the server."))).toBe(
      false,
    );
  });
});
