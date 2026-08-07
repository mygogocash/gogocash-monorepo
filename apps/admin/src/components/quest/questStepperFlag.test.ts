import { describe, expect, it } from "vitest";

import { isQuestStepperEnabled } from "./questStepperFlag";

/**
 * The kill switch for the three-step quest editor.
 *
 * Quest authoring is the only surface for setting up a month's campaign and
 * its prize money, so a layout regression discovered on the 1st has to be
 * revertible without waiting for a deploy. Default ON so the new flow is what
 * an operator actually gets; only the literal "false" falls back, matching the
 * idiom already used by QUEST_AUTO_CLOSE_ENABLED and its siblings.
 */
describe("isQuestStepperEnabled", () => {
  it("given no configuration > then the stepper is on", () => {
    expect(isQuestStepperEnabled(undefined)).toBe(true);
  });

  it("given the literal 'false' > then it falls back to the single page", () => {
    expect(isQuestStepperEnabled("false")).toBe(false);
  });

  it.each(["true", "", "FALSE", "0", "no"])(
    "given %o > then it stays on",
    (raw) => {
      // Not "falsey" — an empty or misspelled value must never silently drop
      // an operator back to a different editor mid-month.
      expect(isQuestStepperEnabled(raw)).toBe(true);
    },
  );
});
