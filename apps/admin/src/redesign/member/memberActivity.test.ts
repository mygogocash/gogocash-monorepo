import { describe, expect, it } from "vitest";

import { MEMBER_ACTIVITY_TYPES } from "@/types/memberActivity";

import { ACTIVITY_TYPES, activityQuery } from "./memberActivity";

const none = { type: "", period: "Last 30 days", search: "" };
// 14/10/2026 at noon in Bangkok.
const noon = new Date("2026-10-14T05:00:00.000Z");

describe("activity filters (board 6A, owner, 25 Oct 2026)", () => {
  it("default > the last 30 Bangkok days, newest 100", () => {
    expect(activityQuery(none, noon)).toEqual({
      from: "2026-09-15",
      limit: 100,
    });
  });

  it("date > counts days in Bangkok, not UTC", () => {
    // 01:30 on 15/10 in Bangkok is still 14/10 in UTC.
    const lateNight = new Date("2026-10-14T18:30:00.000Z");
    expect(
      activityQuery({ ...none, period: "Last 7 days" }, lateNight).from,
    ).toBe("2026-10-09");
  });

  it("all time > no start day", () => {
    expect(activityQuery({ ...none, period: "All time" }, noon)).toEqual({
      limit: 100,
    });
  });

  it("type > a group sends each of its event types", () => {
    expect(activityQuery({ ...none, type: "Cashback" }, noon).types).toEqual([
      "cashback_tracked",
      "cashback_approved",
    ]);
  });

  it("search > trimmed, and left out when blank", () => {
    expect(activityQuery({ ...none, search: "  shopee " }, noon).search).toBe(
      "shopee",
    );
    expect(activityQuery({ ...none, search: "   " }, noon)).not.toHaveProperty(
      "search",
    );
  });

  it("type groups > every event type the server sends sits in exactly one", () => {
    const grouped = ACTIVITY_TYPES.flatMap((group) => group.types);
    expect([...grouped].sort()).toEqual([...MEMBER_ACTIVITY_TYPES].sort());
  });

  it("type > GoGoPass sends all 10 GoGoPass billing event types (#4069 S1d)", () => {
    expect(activityQuery({ ...none, type: "GoGoPass" }, noon).types).toEqual([
      "gogopass_initial",
      "gogopass_renewal",
      "gogopass_product_change",
      "gogopass_cancel",
      "gogopass_uncancel",
      "gogopass_billing_issue",
      "gogopass_expiration",
      "gogopass_refund",
      "gogopass_refund_reversed",
      "gogopass_transfer",
    ]);
  });
});
