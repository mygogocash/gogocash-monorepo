import { describe, expect, it } from "vitest";

import {
  FIXTURE_BRAND_TASK,
  FIXTURE_DEEPLINK_SHOPEE,
  FIXTURE_DEEPLINK_STALE,
  FIXTURE_INSIGHT_SHOPEE,
  FIXTURE_NOW_MS,
  FIXTURE_PARTNER_TASK,
  FIXTURE_QUEST,
  FIXTURE_SPEND_TASK,
} from "./questTasksFixtures";
import {
  bangkokDaysSince,
  brandCountWords,
  brandOrGoalWords,
  brandTaskCount,
  capsWords,
  memberFacingTitle,
  MIN_BRAND_TASKS,
  NO_TAPS_AFTER_DAYS,
  taskKindLabel,
  taskTapSummary,
} from "./questTasksModel";

describe("questTasksModel (#4250)", () => {
  it("labels each task kind in plain words", () => {
    expect(taskKindLabel("brand_purchase")).toBe("Push on brand");
    expect(taskKindLabel("spend_target")).toBe("Reach spend amount");
    expect(taskKindLabel("friend_referral")).toBe("Friend referral");
    expect(taskKindLabel("partner_action")).toBe("Partner action");
  });

  it("counts brand tasks and names the floor", () => {
    expect(brandTaskCount(FIXTURE_QUEST.tasks ?? [])).toBe(2);
    expect(brandCountWords(2)).toBe(
      "2 brands earning points, needs at least 5",
    );
    expect(brandCountWords(5)).toBe("5 brands earning points");
  });

  it("formats brand / spend / partner goals", () => {
    expect(brandOrGoalWords(FIXTURE_BRAND_TASK, "Shopee TH")).toBe("Shopee TH");
    expect(brandOrGoalWords(FIXTURE_SPEND_TASK)).toBe("Spend 1,000.00 THB");
    expect(brandOrGoalWords(FIXTURE_PARTNER_TASK)).toBe("line_oa");
  });

  it("joins Thai and English member titles", () => {
    expect(memberFacingTitle(FIXTURE_BRAND_TASK)).toBe(
      "ช้อปที่ Shopee / Shop at Shopee",
    );
  });

  it("reads reward caps in plain words", () => {
    expect(capsWords(FIXTURE_QUEST)).toEqual({
      awards: "3 times a member can earn each task",
      referrals: "5 friends a member can invite for points",
    });
  });

  it("marks No taps yet after 3 Bangkok days without a tap", () => {
    expect(
      bangkokDaysSince(FIXTURE_DEEPLINK_STALE.latest_click, FIXTURE_NOW_MS),
    ).toBeGreaterThanOrEqual(NO_TAPS_AFTER_DAYS);
    const stale = taskTapSummary(FIXTURE_BRAND_TASK, {
      nowMs: FIXTURE_NOW_MS,
      deeplink: FIXTURE_DEEPLINK_STALE,
      insight: FIXTURE_INSIGHT_SHOPEE,
    });
    expect(stale.noTapsYet).toBe(true);
    expect(stale.people).toBe(18);

    const fresh = taskTapSummary(FIXTURE_BRAND_TASK, {
      nowMs: FIXTURE_NOW_MS,
      deeplink: FIXTURE_DEEPLINK_SHOPEE,
      insight: FIXTURE_INSIGHT_SHOPEE,
    });
    expect(fresh.noTapsYet).toBe(false);
    expect(fresh.lastTapWords).toMatch(/\d{2}\/\d{2}\/\d{4}/);
  });
});
