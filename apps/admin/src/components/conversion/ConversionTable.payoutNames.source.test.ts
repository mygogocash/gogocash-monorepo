import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const conversionTable = readFileSync(
  resolve(here, "ConversionTable.tsx"),
  "utf8",
);
const recentActivity = readFileSync(
  resolve(here, "..", "ecommerce", "RecentActivity.tsx"),
  "utf8",
);

/**
 * The same two minted payouts the customer wallet had to learn to name reach
 * admin's own conversion lists, where they render the raw reserved name. Admin
 * is the surface used to answer "what is this row?", so it is the last place a
 * database sentinel should be the answer.
 */

describe("admin conversion lists > minted payouts read as payouts", () => {
  for (const [label, source] of [
    ["conversion table", conversionTable],
    ["recent activity", recentActivity],
  ] as const) {
    it(`${label} formats the brand through conversionDisplayName`, () => {
      expect(source).toContain("conversionDisplayName");
    });

    it(`${label} never prints a bare offer_name`, () => {
      // `{row.offer_name}` straight into a cell is what shows the sentinel.
      expect(source).not.toMatch(/\{\s*\w+(\.\w+)*\.offer_name\s*\}/);
      expect(source).not.toMatch(/\$\{\w+(\.\w+)*\.offer_name\}/);
    });
  }
});
