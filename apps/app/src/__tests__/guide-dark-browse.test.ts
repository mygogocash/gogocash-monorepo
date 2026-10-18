import { describe, expect, it } from "vitest";

import { guideDayPaletteReads } from "@mobile/test-support/guideDarkGuard";

/* Design-mix dark mode, home and browse pages: every colour follows the theme (useGuide), none read from the day palette. */
describe("design-mix dark mode · home and browse pages", () => {
  it("source > given Home, Discover, Categories, Shops, Search, Saved, Services, Brand and FAQs > no day-palette reads", () => {
    expect(
      guideDayPaletteReads([
        "src/screens/guide/home",
        "src/screens/guide/discover",
        "src/screens/guide/categories",
        "src/screens/guide/shops",
        "src/screens/guide/search",
        "src/screens/guide/saved",
        "src/screens/guide/services",
        "src/screens/guide/brand",
        "src/screens/guide/faqs",
        "src/screens/CustomerHomeScreen.tsx",
      ]),
    ).toEqual([]);
  });
});
