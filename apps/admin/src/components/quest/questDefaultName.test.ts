import { describe, expect, it } from "vitest";

import { defaultQuestName } from "./questDefaultName";

/**
 * The founder names quests "GGQ <month> <year>" by hand today. Pre-filling it
 * removes the step without taking the decision away — the field stays editable
 * and stays optional.
 */
describe("defaultQuestName", () => {
  it("given a start date > then it names the quest for that month", () => {
    expect(defaultQuestName("2026-08-01T00:01")).toBe("GGQ August 2026");
  });

  /**
   * The month comes from the quest's own start date, not from today. A quest
   * for August built during July is still August's quest.
   */
  it("given a start date in a later month > then it uses the start month, not today", () => {
    expect(defaultQuestName("2027-01-01T00:01")).toBe("GGQ January 2027");
  });

  it("given a December start > then the year does not roll over", () => {
    expect(defaultQuestName("2026-12-31T23:59")).toBe("GGQ December 2026");
  });

  /**
   * Parsed off the string rather than through Date, so a browser in any
   * timezone reads the same month. A midnight-on-the-first start date is
   * exactly where a UTC round-trip would slide back into the previous month.
   */
  it("given a start date at midnight on the first > then the month does not slip", () => {
    expect(defaultQuestName("2026-03-01T00:00")).toBe("GGQ March 2026");
  });

  it("given no start date yet > then there is nothing to suggest", () => {
    expect(defaultQuestName("")).toBe("");
  });

  it("given an unparseable start date > then there is nothing to suggest", () => {
    expect(defaultQuestName("not-a-date")).toBe("");
  });

  it("given an impossible month > then there is nothing to suggest", () => {
    expect(defaultQuestName("2026-13-01T00:00")).toBe("");
  });
});
