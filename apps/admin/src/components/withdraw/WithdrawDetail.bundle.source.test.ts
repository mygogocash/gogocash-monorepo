import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * UserActiveBenefits pulls recharts in through UserScoringPanel, and only
 * renders on the flagged subscription tab. A static import put the chart
 * library on every withdrawal-detail load — one of the most-used admin pages.
 */
const source = readFileSync(join(__dirname, "WithdrawDetail.tsx"), "utf8");

describe("WithdrawDetail bundle", () => {
  it("loads UserActiveBenefits on demand, not in the page chunk", () => {
    expect(source).not.toMatch(/^import UserActiveBenefits from/m);
    expect(source).toMatch(
      /const UserActiveBenefits = dynamic\(\s*\(\) => import\("@\/components\/withdraw\/UserActiveBenefits"\)/,
    );
  });
});
