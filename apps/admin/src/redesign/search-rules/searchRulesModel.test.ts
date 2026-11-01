import { describe, expect, it } from "vitest";

import { FIXTURE_RULES_1A } from "./searchRulesFixtures";
import {
  clampWeight,
  countByTreatment,
  filterRules,
  normalizeKeywords,
  searchRuleRows,
  treatmentLabel,
} from "./searchRulesModel";

describe("searchRulesModel", () => {
  it("maps treatments to board words", () => {
    expect(treatmentLabel("pinned")).toBe("Shows first");
    expect(treatmentLabel("boost")).toBe("Moves up");
    expect(treatmentLabel("blocked")).toBe("Hidden");
  });

  it("counts and filters by treatment and query", () => {
    expect(countByTreatment(FIXTURE_RULES_1A)).toEqual({
      pinned: 1,
      boost: 2,
      blocked: 1,
    });
    expect(
      filterRules(FIXTURE_RULES_1A, { treatment: "blocked", query: "" }),
    ).toHaveLength(1);
    expect(
      filterRules(FIXTURE_RULES_1A, { treatment: null, query: "กล้วย" }),
    ).toHaveLength(1);
  });

  it("builds list rows with Hidden as the only danger word", () => {
    const rows = searchRuleRows(FIXTURE_RULES_1A);
    expect(rows.map((row) => row.treatment)).toEqual([
      "Shows first",
      "Moves up",
      "Hidden",
      "Moves up",
    ]);
    expect(rows.find((row) => row.treatment === "Hidden")?.treatmentTone).toBe(
      "danger",
    );
    expect(rows.find((row) => row.id === "sr-boost-1")?.weightLabel).toBe(
      "Weight 7",
    );
  });

  it("normalises keywords and clamps weight", () => {
    expect(normalizeKeywords(" Nike,  nike ,รองเท้า ")).toEqual([
      "nike",
      "รองเท้า",
    ]);
    expect(clampWeight(0)).toBe(1);
    expect(clampWeight(99)).toBe(10);
    expect(clampWeight(4.6)).toBe(5);
  });
});
