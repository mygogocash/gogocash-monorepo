import { describe, expect, it } from "vitest";

import { FIXTURE_STUCK_ROWS } from "./stuckLinksFixtures";
import {
  clearBatchLabel,
  clearableIds,
  filterByStuckFrame,
  refusalReasonWords,
  sortLongestStuckFirst,
  stuckBlockedReason,
  stuckFrameCounts,
  stuckForWords,
  stuckShopLine,
} from "./stuckLinksModel";

describe("stuckLinksModel (#4229)", () => {
  it("sorts longest stuck first", () => {
    const sorted = sortLongestStuckFirst(FIXTURE_STUCK_ROWS);
    expect(sorted.map((row) => row.reservation_id)).toEqual([
      "rsv_longest",
      "rsv_review",
      "rsv_clearable_short",
      "rsv_partner_answered",
    ]);
  });

  it("counts stuck / clearable / review frames", () => {
    expect(stuckFrameCounts(FIXTURE_STUCK_ROWS)).toEqual({
      stuck: 4,
      clearable: 2,
      review: 2,
    });
  });

  it("filters by frame", () => {
    expect(filterByStuckFrame(FIXTURE_STUCK_ROWS, "clearable")).toHaveLength(2);
    expect(filterByStuckFrame(FIXTURE_STUCK_ROWS, "review")).toHaveLength(2);
    expect(filterByStuckFrame(FIXTURE_STUCK_ROWS, null)).toHaveLength(4);
  });

  it("names the batch clear button", () => {
    expect(clearBatchLabel(0)).toBe("Nothing to clear");
    expect(clearBatchLabel(1)).toBe("Clear the 1 that can be cleared");
    expect(clearBatchLabel(4)).toBe("Clear the 4 that can be cleared");
  });

  it("explains blocked and refused rows in plain words", () => {
    const review = FIXTURE_STUCK_ROWS.find(
      (r) => r.reservation_id === "rsv_review",
    )!;
    expect(stuckBlockedReason(review)).toMatch(/Evidence needs review/);
    expect(stuckShopLine(review)).toBe("Offer 4883 · merchant 90122");
    expect(stuckForWords(1)).toBe("Stuck for 1 hour");
    expect(stuckForWords(9.5)).toBe("Stuck for 9.5 hours");
    expect(refusalReasonWords("deeplink_exists")).toMatch(/second one/);
  });

  it("lists clearable reservation ids", () => {
    expect(clearableIds(FIXTURE_STUCK_ROWS)).toEqual([
      "rsv_longest",
      "rsv_clearable_short",
    ]);
  });
});
