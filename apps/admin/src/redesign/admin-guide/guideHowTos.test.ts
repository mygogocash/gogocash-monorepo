import { describe, expect, it } from "vitest";

import {
  GUIDE_GROUPS,
  GUIDE_HOW_TOS,
  filterHowTos,
  findHowTo,
  groupsWithHowTos,
} from "./guideHowTos";

describe("guideHowTos", () => {
  it("has six groups with three how-tos each", () => {
    expect(GUIDE_GROUPS.map((g) => g.label)).toEqual([
      "Money",
      "Conversions",
      "Brands and partners",
      "Marketing and quest",
      "Members",
      "Settings",
    ]);
    expect(GUIDE_HOW_TOS).toHaveLength(18);
    for (const group of GUIDE_GROUPS) {
      expect(
        GUIDE_HOW_TOS.filter((howTo) => howTo.group === group.id),
      ).toHaveLength(3);
    }
  });

  it("filterHowTos matches title or step text, and empty query keeps all", () => {
    expect(filterHowTos(GUIDE_HOW_TOS, "")).toHaveLength(18);
    expect(filterHowTos(GUIDE_HOW_TOS, "withdraw").map((h) => h.id)).toContain(
      "approve-withdraw",
    );
    expect(
      filterHowTos(GUIDE_HOW_TOS, "Guideline 4.8").map((h) => h.id),
    ).toEqual(["turn-sign-in-option"]);
    expect(filterHowTos(GUIDE_HOW_TOS, "zzzz-no-match")).toHaveLength(0);
  });

  it("groupsWithHowTos drops empty groups after a search", () => {
    const matched = filterHowTos(GUIDE_HOW_TOS, "sign-in");
    expect(groupsWithHowTos(matched).map((row) => row.group.label)).toEqual([
      "Settings",
    ]);
  });

  it("findHowTo returns null for a missing id", () => {
    expect(findHowTo("approve-withdraw")?.title).toBe(
      "Approve a withdraw request",
    );
    expect(findHowTo(null)).toBeNull();
    expect(findHowTo("nope")).toBeNull();
  });
});
