import { describe, expect, it } from "vitest";

import { guideDayPaletteReads } from "@mobile/test-support/guideDarkGuard";

/* Design-mix dark mode, GoGoQuest and My Rating Score: every colour follows the theme (useGuide); the band's own pieces read GUIDE_ON_BAND. */
describe("design-mix dark mode · Quest and score pages", () => {
  it("source > given Quest and My Rating Score > no day-palette reads", () => {
    expect(guideDayPaletteReads(["src/screens/guide/quest", "src/screens/guide/score"])).toEqual([]);
  });
});
